import { randomBytes } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createLogger, loadDatabaseConfig, loadEnvFile } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { installJobSchema } from '@poe2/db'
import { createJobList, defineJob } from '@poe2/jobs'
import { runJobCommand } from '@poe2/jobs/command'
import { registry } from '@poe2/tools'
import pg from 'pg'
import { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { runTool } from './run-tool.ts'
import { createRuntime, type Runtime } from './runtime.ts'
import { startWorker } from './worker.ts'

loadEnvFile(process.env)
const testUrl = loadDatabaseConfig(process.env).TEST_DATABASE_URL
if (testUrl === undefined) throw new Error('TEST_DATABASE_URL is required')
const url: string = testUrl

const suffix = randomBytes(4).toString('hex')
const schema = `pgboss_od_${suffix}`
const source = `fixture-${suffix}`
const pool = new pg.Pool({ connectionString: url, max: 2 })
const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
let root: string
let admin: PgBoss
let runtime: Runtime
let workerStartedAt: Date
const SERVER_TOKEN = `srv-token-${suffix}-5b7e1d2f`

vi.setConfig({ testTimeout: 60_000 })

const jobs = createJobList([
  defineJob({
    name: 'fixture-echo',
    description: 'Echoes an id.',
    data: z.object({ id: z.string(), note: z.string().optional() }),
    source,
    dataset: 'echo',
    chat: true,
    runKey: data => data.id,
    handler: ({ id }, { run }) => {
      run.count({ fetched: 1 })
      return { id }
    },
  }),
  defineJob({
    name: 'fixture-plain',
    description: 'Not for chat.',
    data: z.object({}),
    source,
    dataset: 'plain',
    handler: () => null,
  }),
])

type RunRow = {
  id: string
  key: string | null
  trigger: string
  status: string
  attempt: number
  started_at: Date
}

async function rows(): Promise<RunRow[]> {
  const { rows: found } = await pool.query<RunRow>(
    `select id, params->>'id' as key, trigger, status, attempt, started_at
     from ingest_runs where source = $1 order by key`,
    [source],
  )
  return found
}

async function cli(argv: string[]) {
  const out: string[] = []
  const err: string[] = []
  const code = await runJobCommand({
    argv,
    env: { DATABASE_URL: url, USER: 'tester' },
    root: undefined,
    jobs,
    bossSchema: schema,
    stdout: m => out.push(m),
    stderr: m => err.push(m),
  })
  return { code, out: out.join('\n'), err: err.join('\n') }
}

function runIdOf(text: string): string {
  const match = /^run ([0-9a-f-]{36}) /.exec(text)
  if (match?.[1] === undefined) throw new Error(`no run id in: ${text}`)
  return match[1]
}

function tool(name: string, input: unknown) {
  return runTool(registry, name, input, {
    logger,
    transport: 'http',
    runtime,
  })
}

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-on-demand-')))
  await installJobSchema(url, schema)
  admin = new PgBoss({
    connectionString: url,
    schema,
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
  })
  await admin.start()
  for (const job of jobs.list()) await admin.createQueue(job.name)
  runtime = createRuntime({
    config: {
      HTTP_CONTACT: 'dev@example.com',
      HTTP_MAX_WAIT_MS: 30_000,
      DATABASE_URL: url,
      HOSTED: false,
      SERVER_TOKEN,
    },
    logger,
    jobs,
    jobSchema: schema,
  })
})

afterAll(async () => {
  await runtime.close()
  await admin.stop({ graceful: false })
  await pool.query('delete from ingest_runs where source = $1', [source])
  await pool.query(`drop schema if exists "${schema}" cascade`)
  await pool.end()
  rmSync(root, { recursive: true, force: true })
})

describe('run a job on demand, end to end', () => {
  const ids = new Map<string, string>()

  test('a fixture job started from the CLI with no worker is queued and the id comes back at once', async () => {
    const c1 = await cli(['run', 'fixture-echo', '--data', '{"id":"c1"}'])
    expect(c1).toMatchObject({ code: 0, err: '' })
    expect(c1.out).toMatch(/ started\n/)
    ids.set('c1', runIdOf(c1.out))
  })

  test('I3 a second start while the first is queued returns the same run id', async () => {
    const again = await cli(['run', 'fixture-echo', '--data', '{"id":"c1"}'])
    expect(again.code).toBe(0)
    expect(again.out).toMatch(/already queued or running/)
    expect(runIdOf(again.out)).toBe(ids.get('c1'))
  })

  test('I4 a start for another id while c1 is queued is a new run', async () => {
    const c2 = await cli(['run', 'fixture-echo', '--data', '{"id":"c2"}'])
    expect(c2.code).toBe(0)
    expect(runIdOf(c2.out)).not.toBe(ids.get('c1'))
  })

  test('the run_job tool queues a chat job and answers its run id', async () => {
    const t1 = await tool('run_job', {
      job: 'fixture-echo',
      params: { id: 't1' },
    })
    expect(t1).toMatchObject({ kind: 'ok', value: { started: true } })
    if (t1.kind !== 'ok') throw new Error(`run_job: ${t1.kind}`)
    const value = t1.value as { runId: string }
    ids.set('t1', value.runId)
  })

  test('I7 a second run_job for t1 while it is queued answers the same run with started false', async () => {
    const again = await tool('run_job', {
      job: 'fixture-echo',
      params: { id: 't1' },
    })
    expect(again).toMatchObject({ kind: 'ok' })
    if (again.kind !== 'ok') throw new Error(`run_job: ${again.kind}`)
    expect(again.value).toEqual({ runId: ids.get('t1'), started: false })
  })

  test('I8 job_run_status of a queued run says it is waiting for a worker', async () => {
    const status = await tool('job_run_status', { runId: ids.get('t1') })
    expect(status).toMatchObject({
      kind: 'ok',
      value: { status: 'queued', attempt: 0, waitingForWorker: true },
    })
  })

  test('I5 run_job on a job not marked chat answers unknown job and writes no run', async () => {
    const plain = await tool('run_job', { job: 'fixture-plain' })
    expect(plain).toMatchObject({
      kind: 'tool_error',
      message: 'unknown job: fixture-plain',
    })
    expect((await rows()).map(r => [r.key, r.status])).toEqual([
      ['c1', 'queued'],
      ['c2', 'queued'],
      ['t1', 'queued'],
    ])
  })

  test('the worker takes every queued run', async () => {
    workerStartedAt = new Date()
    const worker = await startWorker({
      env: {
        NODE_ENV: 'test',
        LOG_LEVEL: 'info',
        HTTP_CONTACT: 'dev@example.com',
        DATABASE_URL: url,
      },
      root,
      destination: capture().stream,
      stderr: () => undefined,
      jobs,
      schema,
    })
    if (worker.code !== 0) throw new Error('worker did not start')
    try {
      for (let i = 0; i < 100; i++) {
        if ((await rows()).every(r => r.status === 'succeeded')) break
        await sleep(200)
      }
    } finally {
      await worker.close()
    }
    expect((await rows()).map(r => r.status)).toEqual([
      'succeeded',
      'succeeded',
      'succeeded',
    ])
  })

  test.each([
    [
      'I1 a fixture job started from the CLI runs once with trigger cli',
      'c1',
      'cli',
    ],
    [
      'I2 a fixture job started from the run_job tool runs once with trigger tool',
      't1',
      'tool',
    ],
  ])('%s', async (_name, key, trigger) => {
    const matching = (await rows()).filter(r => r.key === key)
    expect(matching).toHaveLength(1)
    const [run] = matching
    expect(run).toMatchObject({
      id: ids.get(key),
      trigger,
      status: 'succeeded',
      attempt: 1,
    })
    expect(run?.started_at.getTime()).toBeGreaterThanOrEqual(
      workerStartedAt.getTime(),
    )
  })

  test('I6 the log holds exactly the runs for c1, c2 and t1', async () => {
    expect((await rows()).map(r => r.key)).toEqual(['c1', 'c2', 't1'])
  })

  test('job_run_status reads a finished run', async () => {
    const status = await tool('job_run_status', { runId: ids.get('c1') })
    expect(status).toMatchObject({
      kind: 'ok',
      value: {
        status: 'succeeded',
        trigger: 'cli',
        startedBy: 'tester',
        counts: { fetched: 1 },
        waitingForWorker: false,
      },
    })
  })

  test('I9 run_job stores params with the server secrets redacted, even in a renamed field', async () => {
    const started = await tool('run_job', {
      job: 'fixture-echo',
      params: { id: 'r1', note: SERVER_TOKEN },
    })
    if (started.kind !== 'ok') throw new Error(`run_job: ${started.kind}`)
    const { runId } = started.value as { runId: string }
    const { rows: found } = await pool.query<{ params: unknown }>(
      'select params from ingest_runs where id = $1',
      [runId],
    )
    expect(found[0]?.params).toEqual({ id: 'r1', note: '[REDACTED]' })
  })
})
