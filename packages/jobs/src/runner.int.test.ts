import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  createLogger,
  loadDatabaseConfig,
  loadEnvFile,
  loggerSettings,
  type Logger,
} from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import { installJobSchema } from '@poe2/db'
import pg from 'pg'
import { PgBoss } from 'pg-boss'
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
import { defineJob, FinalJobError, type RetryOptions } from './define.ts'
import { jobs as shippedJobs } from './index.ts'
import { createJobList, type JobList } from './list.ts'
import { noop } from './noop.ts'
import { startJobRunner, type JobRunner } from './runner.ts'
import { testJobRuntime } from './test-context.ts'
import { sendJob } from './send.ts'

loadEnvFile(process.env)
const testUrl = loadDatabaseConfig(process.env).TEST_DATABASE_URL
if (testUrl === undefined) throw new Error('TEST_DATABASE_URL is required')
const url: string = testUrl

const suffix = () => randomBytes(4).toString('hex')
const schema = `pgboss_t_${suffix()}`
const cronSchema = `${schema}_cron`
const running: JobRunner[] = []

vi.setConfig({ testTimeout: 30_000 })

async function sql<R extends pg.QueryResultRow>(
  text: string,
  values: unknown[] = [],
): Promise<R[]> {
  const client = new pg.Client({ connectionString: url })
  try {
    await client.connect()
    return (await client.query<R>(text, values)).rows
  } finally {
    await client.end()
  }
}

beforeAll(async () => {
  await installJobSchema(url, schema)
  await installJobSchema(url, cronSchema)
})

afterEach(async () => {
  for (const runner of running.splice(0)) await runner.stop()
})

afterAll(async () => {
  await stopAll()
  await sql(`drop schema if exists "${schema}" cascade`)
  await sql(`drop schema if exists "${cronSchema}" cascade`)
})

function testLogger(): { out: Capture; logger: Logger } {
  const out = capture()
  const logger = createLogger(
    { level: 'debug', nodeEnv: 'test', secrets: {} },
    out.stream,
  )
  return { out, logger }
}

async function start(
  list: JobList,
  {
    disabledSchedules = [],
    disabledJobs = [],
    logger = testLogger().logger,
    inSchema = schema,
  }: {
    disabledSchedules?: string[]
    disabledJobs?: string[]
    logger?: Logger
    inSchema?: string
  } = {},
): Promise<PgBoss> {
  const runner = await startJobRunner({
    url,
    jobs: list,
    disabledSchedules,
    disabledJobs,
    logger,
    runtime: testJobRuntime(),
    schema: inSchema,
  })
  running.push(runner)
  return runner.boss
}

async function stopAll(): Promise<void> {
  for (const runner of running.splice(0)) await runner.stop()
}

async function until<T>(
  probe: () => Promise<T | undefined>,
  {
    timeoutMs = 10_000,
    intervalMs = 100,
    describe = () => Promise.resolve(''),
  }: {
    timeoutMs?: number
    intervalMs?: number
    describe?: () => Promise<string>
  } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await probe()
    if (value !== undefined) return value
    if (Date.now() > deadline) {
      throw new Error(
        `timed out after ${String(timeoutMs)} ms ${await describe()}`,
      )
    }
    await sleep(intervalMs)
  }
}

function job(
  name: string,
  extra: {
    cron?: string
    retry?: RetryOptions
    handler?: () => unknown
  } = {},
) {
  return defineJob({
    name,
    description: `test job ${name}`,
    data: z.object({ n: z.number().default(1) }),
    handler: () => ({ ok: true }),
    ...extra,
  })
}

const runLines = (out: Capture) =>
  out.lines().filter(line => line.msg === 'job run')

async function findJob(boss: PgBoss, name: string, id: string) {
  const [found] = await boss.findJobs(name, { id })
  return found
}

async function schedules(boss: PgBoss) {
  return (await boss.getSchedules())
    .map(({ name, cron }) => ({ name, cron }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

describe('running jobs', () => {
  test('sends noop and it completes through the runner', async () => {
    const { out, logger } = testLogger()
    const boss = await start(shippedJobs, {
      logger,
      disabledSchedules: ['noop'],
    })
    const id = await sendJob(boss, noop, {})
    if (id === null) throw new Error('send returned no id')
    await boss.drain('noop')
    expect((await findJob(boss, 'noop', id))?.state).toBe('completed')
    expect(runLines(out)).toEqual([
      expect.objectContaining({
        job: 'noop',
        jobId: id,
        retryCount: 0,
        outcome: 'completed',
      }),
    ])
  })

  test("sendJob rejects data that fails the job's schema without sending", async () => {
    const counted = job(`r7-${suffix()}`)
    const boss = await start(createJobList([counted]))
    await expect(
      sendJob(boss, counted, { n: 'x' } as unknown as { n: number }),
    ).rejects.toBeInstanceOf(z.ZodError)
    const rows = await sql<{ n: number }>(
      `select count(*)::int as n from "${schema}".job where name = $1`,
      [counted.name],
    )
    expect(rows[0]?.n).toBe(0)
  })

  test('the runner logs pg-boss errors without the database URL', async () => {
    const out = capture()
    const logger = createLogger(
      loggerSettings({
        LOG_LEVEL: 'debug',
        NODE_ENV: 'test',
        DATABASE_URL: undefined,
        TEST_DATABASE_URL: url,
      }),
      out.stream,
    )
    const boss = await start(createJobList([job(`r8-${suffix()}`)]), {
      logger,
    })
    boss.emit('error', new Error(`cannot reach ${url}`))
    boss.emit('warning', { message: 'slow query', data: { url } })
    const { password } = new URL(url)
    expect(out.lines().map(line => line.msg)).toContain('job runner error')
    expect(out.lines()).toContainEqual(
      expect.objectContaining({
        msg: 'job runner warning',
        warning: 'slow query',
      }),
    )
    expect(out.text()).toContain('cannot reach [REDACTED]')
    expect(out.text()).not.toContain(url)
    expect(out.text()).not.toContain(`:${password}@`)
  })
})

describe('ctx.send', () => {
  test('a job can send another job through ctx.send', async () => {
    const child = job(`child-${suffix()}`)
    const sent: (string | null)[] = []
    const parent = defineJob({
      name: `parent-${suffix()}`,
      description: 'sends a child twice',
      data: z.object({}),
      handler: async (_data, ctx) => {
        const options = {
          run: { trigger: 'cron' as const, by: 'parent' },
          singletonKey: 'child-once',
          singletonSeconds: 3600,
        }
        sent.push(await ctx.send(child, {}, options))
        sent.push(await ctx.send(child, {}, options))
      },
    })
    const boss = await start(createJobList([parent, child]))
    const id = await sendJob(boss, parent, {})
    if (id === null) throw new Error('send returned no id')
    await until(async () => {
      await boss.drain(parent.name)
      return (await findJob(boss, parent.name, id))?.state === 'completed'
        ? true
        : undefined
    })
    const [first, second] = sent
    expect(first).toEqual(expect.any(String))
    expect(second).toBeNull()
    const [queued] = await boss.findJobs(child.name)
    expect(queued?.data).toEqual({
      _run: { trigger: 'cron', by: 'parent' },
    })
    const rows = await sql<{ n: number }>(
      `select count(*)::int as n from "${schema}".job where name = $1`,
      [child.name],
    )
    expect(rows[0]?.n).toBe(1)
  })
})

describe('retries', () => {
  const { out, logger } = testLogger()
  const failing = job(`r2-${suffix()}`, {
    retry: { retryLimit: 1, retryDelay: 1 },
    handler: () => {
      throw new Error('always fails')
    },
  })
  let finalJob: { state: string; retryCount: number } | undefined

  beforeAll(async () => {
    try {
      const boss = await start(createJobList([failing]), { logger })
      const id = await sendJob(boss, failing, {})
      if (id === null) throw new Error('send returned no id')
      finalJob = await until(async () => {
        await boss.drain(failing.name)
        const found = await findJob(boss, failing.name, id)
        return found?.state === 'failed' ? found : undefined
      })
    } finally {
      await stopAll()
    }
  }, 20_000)

  test('a failing job runs retryLimit + 1 times, then fails', () => {
    expect(finalJob).toMatchObject({ state: 'failed', retryCount: 1 })
  })

  test('each attempt of a retried job logs its own job run line', () => {
    expect(
      runLines(out).map(({ retryCount, outcome }) => ({ retryCount, outcome })),
    ).toEqual([
      { retryCount: 0, outcome: 'failed' },
      { retryCount: 1, outcome: 'failed' },
    ])
  })
})

describe('a final failure', () => {
  const { out, logger } = testLogger()
  const drifting = job(`final-${suffix()}`, {
    retry: { retryLimit: 2, retryDelay: 1 },
    handler: () => {
      throw new FinalJobError('repoe mods: the schema no longer matches')
    },
  })
  let finalJob: { state: string; retryCount: number } | undefined

  beforeAll(async () => {
    try {
      const boss = await start(createJobList([drifting]), { logger })
      const id = await sendJob(boss, drifting, {})
      if (id === null) throw new Error('send returned no id')
      finalJob = await until(async () => {
        await boss.drain(drifting.name)
        const found = await findJob(boss, drifting.name, id)
        return found?.state === 'failed' ? found : undefined
      })
    } finally {
      await stopAll()
    }
  }, 20_000)

  test('a job that throws FinalJobError with retryLimit 2 ends failed after one attempt', () => {
    expect(finalJob).toMatchObject({ state: 'failed', retryCount: 0 })
    expect(
      runLines(out).map(({ retryCount, outcome }) => ({ retryCount, outcome })),
    ).toEqual([{ retryCount: 0, outcome: 'failed' }])
  })
})

describe('queue options', () => {
  test("applies the job's retry options to its queue (backoff on by default)", async () => {
    const name = `r3-${suffix()}`
    let boss = await start(
      createJobList([
        job(name, {
          retry: { retryLimit: 3, retryDelay: 2, retryDelayMax: 10 },
        }),
      ]),
    )
    expect(await boss.getQueue(name)).toMatchObject({
      retryLimit: 3,
      retryDelay: 2,
      retryDelayMax: 10,
      retryBackoff: true,
      expireInSeconds: 900,
    })
    await stopAll()
    boss = await start(createJobList([job(name, { retry: { retryLimit: 5 } })]))
    expect(await boss.getQueue(name)).toMatchObject({ retryLimit: 5 })
  })

  test('a retry option removed from the job resets to the default on restart', async () => {
    const name = `r3b-${suffix()}`
    let boss = await start(
      createJobList([
        job(name, { retry: { retryLimit: 5, retryDelayMax: 10 } }),
      ]),
    )
    expect(await boss.getQueue(name)).toMatchObject({
      retryLimit: 5,
      retryDelayMax: 10,
    })
    await stopAll()
    boss = await start(createJobList([job(name)]))
    const queue = await boss.getQueue(name)
    expect(queue).toMatchObject({ retryLimit: 2, retryBackoff: true })
    expect(queue?.retryDelayMax ?? null).toBeNull()
  })
})

describe('schedules', () => {
  test('schedules every job that declares a cron', async () => {
    const a = job(`r4a-${suffix()}`, { cron: '0 * * * *' })
    const b = job(`r4b-${suffix()}`, { cron: '30 2 * * *' })
    const boss = await start(createJobList([a, b, job(`r4c-${suffix()}`)]))
    expect(await schedules(boss)).toEqual([
      { name: a.name, cron: '0 * * * *' },
      { name: b.name, cron: '30 2 * * *' },
    ])
  })

  test('a schedule named in JOBS_DISABLED_SCHEDULES is unscheduled, and the job still runs when sent', async () => {
    const kept = job(`r5a-${suffix()}`, { cron: '0 * * * *' })
    const off = job(`r5b-${suffix()}`, { cron: '0 * * * *' })
    const list = createJobList([kept, off])
    await start(list)
    await stopAll()
    const { out, logger } = testLogger()
    const boss = await start(list, { disabledSchedules: [off.name], logger })
    expect(await schedules(boss)).toEqual([
      { name: kept.name, cron: '0 * * * *' },
    ])
    expect(
      out.lines().find(line => line.msg === 'schedules synced'),
    ).toMatchObject({ scheduled: [kept.name], unscheduled: [off.name] })
    const id = await sendJob(boss, off, {})
    if (id === null) throw new Error('send returned no id')
    await boss.drain(off.name)
    expect((await findJob(boss, off.name, id))?.state).toBe('completed')
  })

  test('a job named in JOBS_DISABLED is neither scheduled nor taken: a sent job stays queued', async () => {
    const kept = job(`r5c-${suffix()}`, { cron: '0 * * * *' })
    const off = job(`r5d-${suffix()}`, { cron: '0 * * * *' })
    const list = createJobList([kept, off])
    await start(list)
    await stopAll()
    const { out, logger } = testLogger()
    const boss = await start(list, { disabledJobs: [off.name], logger })
    expect(await schedules(boss)).toEqual([
      { name: kept.name, cron: '0 * * * *' },
    ])
    expect(
      out.lines().find(line => line.msg === 'jobs disabled'),
    ).toMatchObject({ disabled: [off.name] })
    const id = await sendJob(boss, off, {})
    if (id === null) throw new Error('send returned no id')
    const keptId = await sendJob(boss, kept, {})
    if (keptId === null) throw new Error('send returned no id')
    await until(async () =>
      (await findJob(boss, kept.name, keptId))?.state === 'completed'
        ? true
        : undefined,
    )
    expect((await findJob(boss, off.name, id))?.state).toBe('created')
  })

  test('removes a stored schedule whose job is no longer declared', async () => {
    const a = job(`r6a-${suffix()}`, { cron: '0 * * * *' })
    const b = job(`r6b-${suffix()}`, { cron: '0 * * * *' })
    await start(createJobList([a, b]))
    await stopAll()
    const boss = await start(createJobList([a]))
    expect(await schedules(boss)).toEqual([{ name: a.name, cron: '0 * * * *' }])
  })

  test('a changed cron replaces the stored one on restart', async () => {
    const name = `r6c-${suffix()}`
    await start(createJobList([job(name, { cron: '0 * * * *' })]))
    await stopAll()
    const boss = await start(createJobList([job(name, { cron: '30 4 * * *' })]))
    expect(await schedules(boss)).toEqual([{ name, cron: '30 4 * * *' }])
  })

  test('removes a keyed schedule stored for a declared job', async () => {
    const declared = job(`r6k-${suffix()}`, { cron: '0 * * * *' })
    const list = createJobList([declared])
    let boss = await start(list)
    await boss.schedule(declared.name, '5 * * * *', {}, { key: 'extra' })
    await stopAll()
    boss = await start(list)
    expect(
      (await boss.getSchedules(declared.name)).map(({ key, cron }) => ({
        key,
        cron,
      })),
    ).toEqual([{ key: '', cron: '0 * * * *' }])
  })

  test('a job created by a schedule completes', async () => {
    const { out, logger } = testLogger()
    const ticked = job(`r10-${suffix()}`, { cron: '* * * * *' })
    const boss = await start(createJobList([ticked]), {
      logger,
      inSchema: cronSchema,
    })
    const jobId = await until(
      async () => {
        const [row] = await boss.getSchedules(ticked.name)
        return row?.lastJobId ?? undefined
      },
      {
        timeoutMs: 130_000,
        intervalMs: 1000,
        describe: async () =>
          JSON.stringify(await boss.getSchedules(ticked.name)),
      },
    )
    const done = await until(async () => {
      await boss.drain(ticked.name)
      const found = await findJob(boss, ticked.name, jobId)
      return found?.state === 'completed' ? found : undefined
    })
    expect(done.data).toEqual({})
    expect(runLines(out)).toContainEqual(
      expect.objectContaining({ jobId, outcome: 'completed' }),
    )
  }, 160_000)
})

describe('a start that fails part way', () => {
  test('stops pg-boss when the schema is missing', async () => {
    const stop = vi.spyOn(PgBoss.prototype, 'stop')
    const missing = `pgboss_missing_${suffix()}`
    try {
      await expect(
        startJobRunner({
          url,
          jobs: createJobList([job(`r11a-${suffix()}`)]),
          disabledSchedules: [],
          logger: testLogger().logger,
          runtime: testJobRuntime(),
          schema: missing,
        }),
      ).rejects.toThrow('run pnpm db:migrate')
      expect(stop).toHaveBeenCalledTimes(1)
    } finally {
      stop.mockRestore()
      await sql(`drop schema if exists "${missing}" cascade`)
    }
  })

  test('stops pg-boss when a step after start throws', async () => {
    const stop = vi.spyOn(PgBoss.prototype, 'stop')
    try {
      await expect(
        startJobRunner({
          url,
          jobs: createJobList([
            job(`r11b-${suffix()}`, { cron: 'not a cron' }),
          ]),
          disabledSchedules: [],
          logger: testLogger().logger,
          runtime: testJobRuntime(),
          schema,
        }),
      ).rejects.toThrow()
      expect(stop).toHaveBeenCalledTimes(1)
    } finally {
      stop.mockRestore()
    }
  })
})
