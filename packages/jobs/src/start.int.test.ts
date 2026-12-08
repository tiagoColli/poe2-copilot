import { createHash, randomBytes } from 'node:crypto'
import {
  createLogger,
  createRedactor,
  loadDatabaseConfig,
  loadEnvFile,
} from '@poe2/core'
import { installJobSchema } from '@poe2/db'
import { createTestDb } from '@poe2/db/testing'
import { PgBoss, type ConstructorOptions } from 'pg-boss'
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
import {
  createJobControl,
  type ControlBoss,
  type JobControl,
  type JobControlOptions,
} from './control.ts'
import { defineJob } from './define.ts'
import { createJobList } from './list.ts'
import { isRefusal, planStart } from './start-plan.ts'

loadEnvFile(process.env)
const config = loadDatabaseConfig(process.env)
const url = config.TEST_DATABASE_URL ?? ''
const suffix = randomBytes(4).toString('hex')
const bossSchema = `pgboss_start_${suffix}`
const source = `src-${suffix}`
const handle = createTestDb(config)
const { db, pool } = handle
const silent = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
let admin: PgBoss
const controls: JobControl[] = []

vi.setConfig({ testTimeout: 30_000 })

const feed = defineJob({
  name: 'feed',
  description: 'feed',
  data: z.object({}),
  source,
  dataset: 'activity',
  handler: () => null,
})
const video = defineJob({
  name: 'video',
  description: 'video',
  data: z.object({ id: z.string() }),
  source,
  dataset: 'summary',
  chat: true,
  runKey: data => data.id,
  handler: () => null,
})
const digest = defineJob({
  name: 'digest',
  description: 'digest',
  data: z.object({}),
  source,
  dataset: 'digest',
  handler: () => null,
})
const unregistered = defineJob({
  name: 'unregistered',
  description: 'no queue',
  data: z.object({}),
  source,
  dataset: 'none',
  handler: () => null,
})
const jobs = createJobList([feed, video, digest, unregistered])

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
  await admin.createQueue('feed')
  await admin.createQueue('video')
  await admin.createQueue('digest')
})

afterEach(async () => {
  for (const control of controls.splice(0)) await control.close()
  await pool.query('delete from ingest_runs where source = $1', [source])
  await pool.query(`delete from "${bossSchema}".job`)
})

afterAll(async () => {
  await admin.stop({ graceful: false })
  await pool.query(`drop schema if exists "${bossSchema}" cascade`)
  await handle.close()
})

function control(overrides: Partial<JobControlOptions> = {}): JobControl {
  const made = createJobControl({
    pool,
    db,
    jobs,
    redactor: createRedactor({}),
    logger: silent,
    trigger: 'cli',
    scope: 'all',
    bossSchema,
    ...overrides,
  })
  controls.push(made)
  return made
}

function wrappedBoss(
  send: (
    real: PgBoss,
    ...args: Parameters<PgBoss['send']>
  ) => ReturnType<PgBoss['send']>,
  seen: ConstructorOptions[] = [],
) {
  return (options: ConstructorOptions): ControlBoss => {
    seen.push(options)
    const real = new PgBoss(options)
    return {
      start: () => real.start(),
      stop: options => real.stop(options),
      on: ((event: 'error', fn: (error: Error) => void) =>
        real.on(event, fn)) as ControlBoss['on'],
      send: ((...args: Parameters<PgBoss['send']>) =>
        send(real, ...args)) as ControlBoss['send'],
    }
  }
}

type RunRow = {
  id: string
  jobId: string
  job: string
  status: string
  trigger: string
  startedBy: string | null
  runKey: string | null
}

async function runs(): Promise<RunRow[]> {
  const { rows } = await pool.query<RunRow>(
    `select id, job_id as "jobId", job, status, trigger,
       started_by as "startedBy", run_key as "runKey"
     from ingest_runs where source = $1 order by id`,
    [source],
  )
  return rows
}

async function bossJobs(): Promise<
  { id: string; name: string; data: unknown }[]
> {
  const { rows } = await pool.query<{
    id: string
    name: string
    data: unknown
  }>(`select id, name, data from "${bossSchema}".job order by created_on`)
  return rows
}

function feedLock(): string {
  const plan = planStart(
    jobs,
    'feed',
    {},
    {
      trigger: 'cli',
      by: null,
      scope: 'all',
      now: new Date(),
      redactor: createRedactor({}),
    },
  )
  if (isRefusal(plan)) throw new Error('feed refused')
  return `job-start:${plan.lockKey}`
}

async function holdingFeedLock(
  fn: (release: () => Promise<void>) => Promise<void>,
): Promise<void> {
  const holder = await pool.connect()
  try {
    await holder.query('begin')
    await holder.query(
      'select pg_advisory_xact_lock(hashtextextended($1, 0))',
      [feedLock()],
    )
    await fn(async () => {
      await holder.query('rollback')
    })
  } finally {
    const broken = await holder
      .query('rollback')
      .then(() => undefined)
      .catch((error: unknown) => error as Error)
    holder.release(broken)
  }
}

async function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`no answer within ${String(ms)} ms`))
    }, ms)
  })
  try {
    return await Promise.race([promise, late])
  } finally {
    clearTimeout(timer)
  }
}

const sha256 = (key: string) => createHash('sha256').update(key).digest('hex')

function started(result: Awaited<ReturnType<JobControl['start']>>) {
  if ('refused' in result) throw new Error(`refused: ${result.message}`)
  return result
}

describe('startJob through the job control', () => {
  test('X1 start writes a queued run and a pg-boss job with the same id and _run { trigger: cli, by }', async () => {
    const result = started(await control().start('feed', {}, 'tiago'))

    expect(result.started).toBe(true)
    expect(await runs()).toEqual([
      {
        id: result.runId,
        jobId: result.jobId,
        job: 'feed',
        status: 'queued',
        trigger: 'cli',
        startedBy: 'tiago',
        runKey: null,
      },
    ])
    expect(await bossJobs()).toEqual([
      {
        id: result.jobId,
        name: 'feed',
        data: { _run: { trigger: 'cli', by: 'tiago' } },
      },
    ])
  })

  test('X2 start returns the run id with no worker running, and the run reads queued', async () => {
    const c = control()
    const result = started(await c.start('feed', {}, null))
    const status = await c.status(result.runId)

    expect(status?.run.status).toBe('queued')
    expect(status?.waitingForWorker).toBe(true)
  })

  test('X3 a second start while the first is queued returns the same run id and sends nothing', async () => {
    const c = control()
    const first = started(await c.start('feed', {}, null))
    const second = started(await c.start('feed', {}, null))

    expect(second).toEqual({ ...first, started: false })
    expect(await bossJobs()).toHaveLength(1)
  })

  test('X4 two starts at once from two controls wait on one lock and enqueue one job', async () => {
    await holdingFeedLock(async release => {
      const both = Promise.all([
        control().start('feed', {}, null),
        control().start('feed', {}, null),
      ])
      both.catch(() => undefined)
      await vi.waitFor(
        async () => {
          const { rows } = await pool.query<{ waiting: number }>(
            `select count(*)::int as waiting from pg_locks
             where locktype = 'advisory' and not granted
               and ((classid::bigint << 32) | objid::bigint)
                 = hashtextextended($1, 0)`,
            [feedLock()],
          )
          expect(rows[0]?.waiting).toBe(2)
        },
        { timeout: 10_000, interval: 50 },
      )
      await release()
      const [a, b] = await both

      expect(started(a).runId).toBe(started(b).runId)
      expect([started(a).started, started(b).started].sort()).toEqual([
        false,
        true,
      ])
      expect(await runs()).toHaveLength(1)
      expect(await bossJobs()).toHaveLength(1)
    })
  })

  test('X5 a start with a different runKey enqueues a new run', async () => {
    const c = control()
    const a = started(await c.start('video', { id: 'a' }, null))
    const b = started(await c.start('video', { id: 'b' }, null))

    expect(b.runId).not.toBe(a.runId)
    expect((await runs()).map(r => r.runKey).sort()).toEqual(
      [sha256('a'), sha256('b')].sort(),
    )
    expect(await bossJobs()).toHaveLength(2)
  })

  test('X6 a job whose queue does not exist is refused as queue_missing and writes no run', async () => {
    expect(await control().start('unregistered', {}, null)).toEqual({
      refused: 'queue_missing',
      message:
        'the worker has not registered job unregistered yet: restart or deploy the worker',
    })
    expect(await runs()).toEqual([])
    expect(await bossJobs()).toEqual([])
  })

  test('X7 a send that fails after writing rolls back the run and the job', async () => {
    const c = control({
      createBoss: wrappedBoss(async (real, ...args) => {
        await real.send(...args)
        throw new Error('send broke')
      }),
    })

    await expect(c.start('feed', {}, null)).rejects.toThrow('send broke')
    expect(await runs()).toEqual([])
    expect(await bossJobs()).toEqual([])
  })

  test('X11 a send that returns null throws and rolls back', async () => {
    const c = control({
      createBoss: wrappedBoss(async (real, ...args) => {
        await real.send(...args)
        return null
      }),
    })

    await expect(c.start('feed', {}, null)).rejects.toThrow(
      'pg-boss did not enqueue job feed',
    )
    expect(await runs()).toEqual([])
    expect(await bossJobs()).toEqual([])
  })

  test('X8 status of a non-uuid or an unknown run is undefined', async () => {
    const c = control()
    expect(await c.status('nope')).toBeUndefined()
    expect(
      await c.status('00000000-0000-4000-8000-000000000000'),
    ).toBeUndefined()
  })

  test('X9 a chat-scoped control lists only chat jobs and answers a non-chat job as unknown, writing nothing', async () => {
    const c = control({ trigger: 'tool', scope: 'chat' })

    expect(c.list().map(j => j.name)).toEqual(['video'])
    expect(await c.start('feed', {}, null)).toEqual({
      refused: 'unknown_job',
      message: 'unknown job: feed',
    })
    expect(await runs()).toEqual([])
    expect(await bossJobs()).toEqual([])

    const tool = started(await c.start('video', { id: 'v' }, null))
    expect((await runs())[0]).toMatchObject({
      id: tool.runId,
      trigger: 'tool',
      startedBy: null,
    })
  })

  test('X12 a run that pg-boss no longer holds does not block a new start', async () => {
    const c = control()
    const first = started(await c.start('feed', {}, null))
    await admin.deleteJob('feed', first.jobId)

    const second = started(await c.start('feed', {}, null))
    expect(second.started).toBe(true)
    expect(second.runId).not.toBe(first.runId)
  })

  test('X10 the control runs pg-boss over the given pool: no pool of its own, and a rolled-back send leaves no job', async () => {
    const seen: ConstructorOptions[] = []
    const c = control({
      createBoss: wrappedBoss(async (real, ...args) => {
        await real.send(...args)
        throw new Error('send broke')
      }, seen),
    })

    await expect(c.start('feed', {}, null)).rejects.toThrow('send broke')
    expect(seen).toHaveLength(1)
    expect(seen[0]?.db).toBeDefined()
    expect(seen[0]?.connectionString).toBeUndefined()
    expect(await bossJobs()).toEqual([])
  })

  test.each([
    ['deleted', (id: string) => admin.deleteJob('feed', id)],
    ['cancelled', (id: string) => admin.cancel('feed', id)],
  ])(
    'X13 status of a queued run whose pg-boss job is %s shows abandoned, not waiting for a worker',
    async (_, endJob) => {
      const c = control()
      const run = started(await c.start('feed', {}, null))
      await endJob(run.jobId)

      const status = await c.status(run.runId)
      expect(status?.run.status).toBe('abandoned')
      expect(status?.waitingForWorker).toBe(false)
    },
  )

  test('X15 two jobs on one source with other datasets each start a run', async () => {
    const c = control()
    const a = started(await c.start('feed', {}, null))
    const b = started(await c.start('digest', {}, null))

    expect([a.started, b.started]).toEqual([true, true])
    expect(b.runId).not.toBe(a.runId)
    expect(await runs()).toHaveLength(2)
  })

  test('X18 a queue dropped after pg-boss cached it is refused as queue_missing and writes no run', async () => {
    const c = control()
    started(await c.start('video', { id: 'cached' }, null))
    await admin.deleteQueue('video')
    try {
      expect(await c.start('video', { id: 'after' }, null)).toEqual({
        refused: 'queue_missing',
        message:
          'the worker has not registered job video yet: restart or deploy the worker',
      })
      expect((await runs()).map(r => r.runKey)).toEqual([sha256('cached')])
    } finally {
      await admin.createQueue('video')
    }
  })

  test('X16 a start that waits on the lock past the lock timeout is refused as busy and writes nothing', async () => {
    await holdingFeedLock(async () => {
      const start = control({ startLockTimeoutMs: 200 }).start('feed', {}, null)
      expect(await within(start, 3_000)).toEqual({
        refused: 'busy',
        message: 'another start of job feed is in progress: try again',
      })
    })
    expect(await runs()).toEqual([])
    expect(await bossJobs()).toEqual([])
  })

  test('X17 a queued run that finishes while status reads it shows its final status, not abandoned', async () => {
    const run = started(await control().start('feed', {}, null))
    let finished = 0
    const finishing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== 'execute') {
          return Reflect.get(target, prop, receiver) as unknown
        }
        return async (...args: Parameters<typeof db.execute>) => {
          if (finished === 0) {
            await pool.query(
              `update ingest_runs set status = 'succeeded', attempt = 1,
                 finished_at = now() where id = $1 and status = 'queued'`,
              [run.runId],
            )
            await admin.deleteJob('feed', run.jobId)
          }
          finished += 1
          return target.execute(...args)
        }
      },
    })

    const status = await control({ db: finishing }).status(run.runId)
    expect(finished).toBe(1)
    expect(status?.run.status).toBe('succeeded')
    expect(status?.waitingForWorker).toBe(false)
  })

  test('X14 status with eventLimit passes it to the run log', async () => {
    const c = control()
    const run = started(await c.start('feed', {}, null))
    for (const message of ['one', 'two', 'three']) {
      await pool.query(
        `insert into ingest_events (run_id, time, level, step, message)
         values ($1, now(), 'info', 's', $2)`,
        [run.runId, message],
      )
    }

    const status = await c.status(run.runId, { eventLimit: 2 })
    expect(status?.events.map(e => e.message)).toEqual(['two', 'three'])
    expect(status?.eventCount).toBe(3)
  })
})
