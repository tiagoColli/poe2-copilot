import { randomBytes } from 'node:crypto'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { loadDatabaseConfig, loadEnvFile } from '@poe2/core'
import { installJobSchema } from '@poe2/db'
import { createTestDb } from '@poe2/db/testing'
import { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { defineJob } from './define.ts'
import { QUEUED_HINT, runJobCommand } from './job-command.ts'
import { createJobList } from './list.ts'

loadEnvFile(process.env)
const config = loadDatabaseConfig(process.env)
const url = config.TEST_DATABASE_URL ?? ''
const suffix = randomBytes(4).toString('hex')
const bossSchema = `pgboss_cli_${suffix}`
const source = `src-${suffix}`
const handle = createTestDb(config)
const { pool } = handle
let admin: PgBoss

vi.setConfig({ testTimeout: 30_000 })

const jobs = createJobList([
  defineJob({
    name: 'video',
    description: 'video',
    data: z.object({ id: z.string(), note: z.string().optional() }),
    source,
    dataset: 'summary',
    runKey: data => data.id,
    handler: () => null,
  }),
])

beforeAll(async () => {
  await installJobSchema(url, bossSchema)
  admin = new PgBoss({
    connectionString: url,
    schema: bossSchema,
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
  })
  await admin.start()
  await admin.createQueue('video')
})

afterAll(async () => {
  await admin.stop({ graceful: false })
  await pool.query('delete from ingest_runs where source = $1', [source])
  await pool.query(`drop schema if exists "${bossSchema}" cascade`)
  await handle.close()
})

async function cli(
  argv: string[],
  env: Record<string, string> = { DATABASE_URL: url, USER: 'tester' },
) {
  const out: string[] = []
  const err: string[] = []
  const code = await runJobCommand({
    argv,
    env,
    root: undefined,
    jobs,
    bossSchema,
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

describe('pnpm job against the test database', () => {
  test('job run prints the run id, started, the job id and the database host without its password', async () => {
    const { code, out, err } = await cli([
      'run',
      'video',
      '--data',
      '{"id":"c1"}',
    ])
    const parsed = new URL(url)

    expect(code).toBe(0)
    expect(err).toBe('')
    expect(out).toMatch(
      /^run [0-9a-f-]{36} started\njob [0-9a-f-]{36}\ndatabase .+$/,
    )
    expect(out).toContain(`database ${parsed.host}`)
    expect(out).not.toContain(decodeURIComponent(parsed.password))
    expect(out).not.toContain(decodeURIComponent(parsed.username))

    const again = await cli(['run', 'video', '--data', '{"id":"c1"}'])
    expect(again.code).toBe(0)
    expect(again.out).toMatch(/already queued or running/)
    expect(runIdOf(again.out)).toBe(runIdOf(out))
  })

  test('job status prints a queued run and says no worker has taken it yet', async () => {
    const started = await cli(['run', 'video', '--data', '{"id":"s1"}'])
    const runId = runIdOf(started.out)

    const { code, out } = await cli(['status', runId])

    expect(code).toBe(0)
    expect(out).toContain(`run ${runId}`)
    expect(out).toContain('status: queued')
    expect(out).toContain('trigger: cli  started by: tester')
    expect(out).toContain('attempt: 0')
    expect(out).toContain(QUEUED_HINT)
  })

  test('job status of a finished run prints its events', async () => {
    const started = await cli(['run', 'video', '--data', '{"id":"f1"}'])
    const runId = runIdOf(started.out)
    await pool.query(
      `update ingest_runs set status = 'succeeded', attempt = 1,
         finished_at = started_at, fetched = 3 where id = $1`,
      [runId],
    )
    await pool.query(
      `insert into ingest_events (run_id, time, level, step, message)
       values ($1, now(), 'info', 'fetch', 'got 3 items')`,
      [runId],
    )

    const { code, out } = await cli(['status', runId])

    expect(code).toBe(0)
    expect(out).toContain('status: succeeded')
    expect(out).toContain('fetched 3')
    expect(out).toContain('events: 1')
    expect(out).toMatch(/info fetch: got 3 items/)
    expect(out).not.toContain(QUEUED_HINT)
  })

  test('a refusal goes to stderr with its issues and exits 1', async () => {
    const { code, out, err } = await cli(['run', 'video', '--data', '{"id":3}'])

    expect(code).toBe(1)
    expect(out).toBe('')
    expect(err).toMatch(/^invalid params for job video\n {2}id: /)
  })

  test('status of an unknown run exits 1', async () => {
    const runId = '00000000-0000-4000-8000-000000000000'
    const { code, err } = await cli(['status', runId])

    expect(code).toBe(1)
    expect(err).toBe(`no run ${runId}`)
  })

  test('job run stores params with every secret env value redacted, even in a renamed field', async () => {
    const token = 'srv-token-5b7e1d2f'
    const { code, out } = await cli(
      ['run', 'video', '--data', JSON.stringify({ id: 'r1', note: token })],
      { DATABASE_URL: url, USER: 'tester', SERVER_TOKEN: token },
    )

    expect(code).toBe(0)
    const { rows } = await pool.query<{ params: unknown }>(
      'select params from ingest_runs where id = $1',
      [runIdOf(out)],
    )
    expect(rows[0]?.params).toEqual({ id: 'r1', note: '[REDACTED]' })
  })

  test('a database that refuses the connection exits 1 without printing the password', async () => {
    const down = 'postgres://cli-user:pw-down-7c1e@127.0.0.1:1/nothing'
    const { code, out, err } = await cli(
      ['run', 'video', '--data', '{"id":"d1"}'],
      { DATABASE_URL: down, USER: 'tester' },
    )

    expect(code).toBe(1)
    expect(out).toBe('')
    expect(err).not.toBe('')
    expect(err).not.toContain('pw-down-7c1e')
  })

  test.each([
    ['status', ['status', '00000000-0000-4000-8000-000000000000']],
    ['run', ['run', 'video', '--data', '{"id":"t1"}']],
  ])(
    'job %s against a database that never answers gives up after one connect timeout',
    async (_, argv) => {
      const sockets: Socket[] = []
      const server = createServer(socket => sockets.push(socket))
      await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
      const { port } = server.address() as AddressInfo
      const silent = `postgres://cli-user:pw-slow-3a9d@127.0.0.1:${String(port)}/nothing`
      try {
        const began = Date.now()
        const { code, err } = await cli(argv, {
          DATABASE_URL: silent,
          USER: 'tester',
        })
        const elapsed = Date.now() - began

        expect(code).toBe(1)
        expect(err).not.toContain('pw-slow-3a9d')
        expect(elapsed).toBeGreaterThanOrEqual(4_500)
        expect(elapsed).toBeLessThan(8_000)
      } finally {
        for (const socket of sockets) socket.destroy()
        await new Promise(done => server.close(done))
      }
    },
  )
})
