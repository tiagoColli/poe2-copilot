import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  createLogger,
  createRedactor,
  loadDatabaseConfig,
  loadEnvFile,
  secretKeys,
  type Redactor,
} from '@poe2/core'
import {
  createRunStore,
  getRun,
  installJobSchema,
  type RunView,
  type RunStore,
} from '@poe2/db'
import { createTestDb } from '@poe2/db/testing'
import type { PgBoss } from 'pg-boss'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest'
import { z } from 'zod'
import { defineJob, type Job, type JobContext } from './define.ts'
import { jobs as shippedJobs } from './index.ts'
import { createJobList } from './list.ts'
import { startJobRunner, type JobRunner } from './runner.ts'
import { testJobRuntime } from './test-context.ts'

loadEnvFile(process.env)
const config = loadDatabaseConfig(process.env)
const testUrl = config.TEST_DATABASE_URL
if (testUrl === undefined) throw new Error('TEST_DATABASE_URL is required')
const url: string = testUrl

const suffix = () => randomBytes(4).toString('hex')
const schema = `pgboss_rl_${suffix()}`
const handle = createTestDb(config)
const { db, pool } = handle
const running: JobRunner[] = []
const silent = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

vi.setConfig({ testTimeout: 30_000 })

beforeAll(async () => {
  await installJobSchema(url, schema)
})

afterEach(async () => {
  for (const runner of running.splice(0)) await runner.stop()
})

afterAll(async () => {
  for (const runner of running.splice(0)) await runner.stop()
  await pool.query(`drop schema if exists "${schema}" cascade`)
  await handle.close()
})

async function start(
  list: readonly Job[],
  {
    runStore = createRunStore(db),
    redactor = createRedactor({}),
  }: { runStore?: RunStore; redactor?: Redactor } = {},
): Promise<PgBoss> {
  const runner = await startJobRunner({
    url,
    jobs: createJobList(list),
    disabledSchedules: list.filter(j => j.cron).map(j => j.name),
    logger: silent,
    runtime: { ...testJobRuntime({ db, redactor }), runStore },
    schema,
  })
  running.push(runner)
  return runner.boss
}

async function send(boss: PgBoss, name: string, data: unknown) {
  const id = await boss.send(name, data as object)
  if (id === null) throw new Error('send returned no id')
  return id
}

async function runOf(jobId: string): Promise<RunView | undefined> {
  const rows = await pool.query<{ id: string }>(
    'select id from ingest_runs where job_id = $1::uuid',
    [jobId],
  )
  const id = rows.rows[0]?.id
  return id === undefined ? undefined : (await getRun(db, id, new Date()))?.run
}

async function until<T>(
  probe: () => Promise<T | undefined>,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await probe()
    if (value !== undefined) return value
    if (Date.now() > deadline) {
      throw new Error(`timed out after ${String(timeoutMs)} ms`)
    }
    await sleep(50)
  }
}

const finished = (jobId: string) =>
  until(async () => {
    const run = await runOf(jobId)
    return run && run.status !== 'running' ? run : undefined
  })

async function rowsText(runId: string): Promise<string> {
  const result = await pool.query<{ text: string }>(
    `select row_to_json(r)::text as text from ingest_runs r
       where r.id = $1::uuid or r.parent_run_id = $1::uuid
     union all
     select row_to_json(e)::text from ingest_events e
       where e.run_id in (select id from ingest_runs
         where id = $1::uuid or parent_run_id = $1::uuid)`,
    [runId],
  )
  return result.rows.map(row => row.text).join('\n')
}

async function jobOutput(jobId: string): Promise<string> {
  const result = await pool.query<{ text: string | null }>(
    `select output::text as text from "${schema}".job where id = $1::uuid`,
    [jobId],
  )
  return result.rows[0]?.text ?? ''
}

function probe(
  handler: (data: { n: number }, ctx: JobContext) => unknown,
  extra: Partial<Job> = {},
) {
  return defineJob({
    name: `rl-${suffix()}`,
    description: 'run log probe',
    data: z.object({ n: z.number().default(1) }),
    retry: { retryLimit: 0 },
    ...extra,
    handler,
  })
}

describe('the runner writes a run for every job', () => {
  test('a job created by its cron schedule writes one succeeded run with trigger cron', async () => {
    const boss = await start(shippedJobs.list())
    const id = await send(boss, 'noop', {})
    const run = await finished(id)
    expect(run).toMatchObject({
      job: 'noop',
      trigger: 'cron',
      startedBy: null,
      status: 'succeeded',
      attempt: 1,
      skipped: 0,
      params: {},
    })
    const details = await getRun(db, run.id, new Date())
    expect(details?.events).toEqual([
      expect.objectContaining({
        level: 'info',
        step: 'noop',
        message: 'nothing to do',
      }),
    ])
  })

  test('a scheduled job with data null is a cron run', async () => {
    const job = probe(() => null)
    const boss = await start([job])
    const run = await finished(await send(boss, job.name, null))
    expect(run).toMatchObject({ trigger: 'cron', status: 'succeeded' })
  })

  test('a sent job with _run stores its trigger, who started it and the rest as params', async () => {
    const job = probe(() => null)
    const boss = await start([job])
    const id = await send(boss, job.name, {
      _run: { trigger: 'cli', by: 'tiago' },
      n: 1,
    })
    expect(await finished(id)).toMatchObject({
      trigger: 'cli',
      startedBy: 'tiago',
      params: { n: 1 },
      status: 'succeeded',
    })
  })

  test('a failing handler leaves the run failed with its message', async () => {
    const job = probe(() => {
      throw new Error('the source said no')
    })
    const boss = await start([job])
    expect(await finished(await send(boss, job.name, {}))).toMatchObject({
      status: 'failed',
      error: { name: 'Error', message: 'the source said no' },
    })
  })

  test('data that fails the schema fails the run without calling the handler', async () => {
    let called = 0
    const job = probe(() => (called += 1))
    const boss = await start([job])
    const run = await finished(await send(boss, job.name, { n: 'x' }))
    expect(run).toMatchObject({ status: 'failed', error: { name: 'ZodError' } })
    expect(called).toBe(0)
  })

  test('a handler that outlives expireInSeconds leaves the run expired and the retry resumes the same run as attempt 2', async () => {
    const job = probe(
      async (_data, ctx) => {
        if (ctx.retryCount === 0) await sleep(1500)
      },
      { retry: { retryLimit: 1, retryDelay: 0, expireInSeconds: 1 } },
    )
    const boss = await start([job])
    const id = await send(boss, job.name, {})
    const expired = await until(async () => {
      const run = await runOf(id)
      return run?.status === 'expired' ? run : undefined
    })
    expect(expired).toMatchObject({ attempt: 1, error: { name: 'Expired' } })
    const done = await until(async () => {
      const run = await runOf(id)
      return run?.status === 'succeeded' ? run : undefined
    })
    expect(done).toMatchObject({ id: expired.id, attempt: 2, error: null })
    const details = await getRun(db, done.id, new Date())
    expect(details?.events.map(e => e.message)).toContain('attempt 2 started')
  }, 30_000)

  test('a run the store cannot open fails the attempt before the handler, and the retry runs', async () => {
    const retries: number[] = []
    const job = probe((_data, ctx) => retries.push(ctx.retryCount), {
      retry: { retryLimit: 1, retryDelay: 0 },
    })
    const real = createRunStore(db)
    let refused = 0
    const flaky: RunStore = {
      ...real,
      open: run => {
        if (refused === 0) {
          refused += 1
          return Promise.reject(new Error('db hiccup'))
        }
        return real.open(run)
      },
    }
    const boss = await start([job], { runStore: flaky })
    const run = await finished(await send(boss, job.name, {}))
    expect(run).toMatchObject({ status: 'succeeded', attempt: 2 })
    expect(retries).toEqual([1])
  }, 30_000)

  test('a job with a dataset writes the parent and the child run', async () => {
    const job = probe(async (_data, ctx) => {
      ctx.run.count({ fetched: 1 })
      await ctx.run.dataset('mods', async child => {
        child.count({ upserted: 4 })
        await child.event('info', 'mods', 'stored')
      })
    })
    const boss = await start([job])
    const run = await finished(await send(boss, job.name, {}))
    const details = await getRun(db, run.id, new Date())
    expect(details?.run).toMatchObject({ fetched: 1, upserted: 4 })
    expect(details?.children).toEqual([
      expect.objectContaining({
        dataset: 'mods',
        status: 'succeeded',
        upserted: 4,
        parentRunId: run.id,
      }),
    ])
  })

  test('a retry resumes the child run of a dataset that failed on the first attempt', async () => {
    const job = probe(
      async (_data, ctx) => {
        await ctx.run.dataset('mods', child => {
          child.count({ upserted: ctx.retryCount + 1 })
          if (ctx.retryCount === 0) throw new Error('first try')
        })
      },
      { retry: { retryLimit: 1, retryDelay: 0 } },
    )
    const boss = await start([job])
    const id = await send(boss, job.name, {})
    const run = await until(async () => {
      const found = await runOf(id)
      return found?.status === 'succeeded' ? found : undefined
    })
    expect(run).toMatchObject({ attempt: 2 })
    const details = await getRun(db, run.id, new Date())
    expect(details?.children).toEqual([
      expect.objectContaining({
        dataset: 'mods',
        attempt: 2,
        status: 'succeeded',
        upserted: 2,
        error: null,
      }),
    ])
  })
})

describe('what the run log stores is redacted', () => {
  const secretFor = (key: string) => `pw-${key.toLowerCase()}-${suffix()}x9`

  test.each([...secretKeys, 'FAKE_API_KEY'])(
    'no secret value appears in any ingest_runs or ingest_events row (%s)',
    async key => {
      const secret = secretFor(key)
      const job = defineJob({
        name: `rl-${suffix()}`,
        description: 'leaks on purpose',
        data: z.object({ conn: z.string() }),
        retry: { retryLimit: 0 },
        handler: async ({ conn }, ctx) => {
          await ctx.run.event('info', 'fetch', 'calling', {
            target: `https://h.test/a?q=${conn}`,
            renamed: conn,
          })
          ctx.run.setLabel(`v ${conn}`)
          ctx.run.setRawHash(`h ${conn}`)
          await ctx.run.addCost({ [`k-${conn}`]: 1 })
          await ctx.run.dataset(`d-${conn}`, child =>
            child.event('info', 'child', 'in the child'),
          )
          throw new Error(`connect with ${conn} failed`)
        },
      })
      const boss = await start([job], {
        redactor: createRedactor({ [key]: secret }),
      })
      const id = await send(boss, job.name, {
        _run: { trigger: 'cli', by: secret },
        conn: secret,
      })
      const run = await finished(id)
      expect(run.status).toBe('failed')
      const text = await rowsText(run.id)
      expect(text).toContain('calling')
      expect(text).toContain('in the child')
      expect(text).toContain('[REDACTED]')
      expect(text).not.toContain(secret)
      const output = await until(async () => {
        const found = await jobOutput(id)
        return found.includes('connect with') ? found : undefined
      })
      expect(output).toContain('[REDACTED]')
      expect(output).not.toContain(secret)
    },
  )

  test('a protected transcript appears in no run-log row', async () => {
    const words = Array.from({ length: 80 }, () => suffix()).join(' ')
    const transcript = `marker ${words}`
    const job = probe(async (_data, ctx) => {
      ctx.run.protect(transcript)
      await ctx.run.dataset('captions', async child => {
        await child.event('warn', 'parse', 'odd line', {
          line: transcript.slice(100, 300),
        })
      })
      throw new Error(`could not parse near "${transcript.slice(40, 104)}"`)
    })
    const boss = await start([job])
    const id = await send(boss, job.name, {})
    const run = await finished(id)
    expect(run.status).toBe('failed')
    const text = await rowsText(run.id)
    expect(text).toContain('odd line')
    const output = await until(async () => {
      const found = await jobOutput(id)
      return found.includes('could not parse') ? found : undefined
    })
    for (let i = 0; i + 32 <= transcript.length; i += 1) {
      expect(text).not.toContain(transcript.slice(i, i + 32))
      expect(output).not.toContain(transcript.slice(i, i + 32))
    }
  })
})

describe('purge-run-events', () => {
  test('the purge job deletes old events, keeps runs and writes no run of its own', async () => {
    const store = createRunStore(db)
    const now = Date.now()
    const runId = await store.open({
      jobId: crypto.randomUUID(),
      job: `rl-old-${suffix()}`,
      source: null,
      dataset: null,
      trigger: 'cron',
      startedBy: null,
      params: {},
      attempt: 1,
      startedAt: new Date(now - 40 * 86_400_000),
      expiresAt: new Date(now - 40 * 86_400_000 + 900_000),
    })
    const day = 86_400_000
    await store.event(runId, {
      time: new Date(now - 31 * day),
      level: 'info',
      step: 's',
      message: 'old',
    })
    await store.event(runId, {
      time: new Date(now - 29 * day),
      level: 'info',
      step: 's',
      message: 'recent',
    })
    const purge = shippedJobs.get('purge-run-events')
    if (purge === undefined) throw new Error('purge-run-events is not shipped')
    const boss = await start([purge])
    const id = await send(boss, purge.name, {})
    await until(async () => {
      const [found] = await boss.findJobs(purge.name, { id })
      return found?.state === 'completed' ? found : undefined
    })
    const details = await getRun(db, runId, new Date())
    expect(details?.events.map(e => e.message)).toEqual(['recent'])
    expect(await runOf(id)).toBeUndefined()
  })
})
