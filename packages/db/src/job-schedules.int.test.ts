import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { PgBoss } from 'pg-boss'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'
import { installJobSchema } from './jobs-schema.ts'
import { registeredSchedules, schedulerState } from './job-schedules.ts'
import { randomName, testConfig, testDatabaseUrl } from './test-databases.ts'
import { createTestDb } from './testing.ts'

vi.setConfig({ testTimeout: 30_000 })

const url = testDatabaseUrl()
const handle = createTestDb(testConfig())
const { db } = handle
const bossSchema = randomName('pgboss_sched')
beforeAll(async () => {
  await installJobSchema(url, bossSchema)
})

afterAll(async () => {
  await handle.pool.query(`drop schema if exists "${bossSchema}" cascade`)
  await handle.close()
})

beforeEach(async () => {
  await db.execute(sql`delete from ${sql.identifier(bossSchema)}.instance`)
})

type InstanceRow = {
  schedule: boolean
  seconds: number
  heartbeatAgoMs: number
  stoppedAgoMs: number | null
}

async function addInstance(row: InstanceRow): Promise<Date> {
  const clock = sql`${sql.identifier(bossSchema)}.job_now()`
  const stopped =
    row.stoppedAgoMs === null
      ? sql`null`
      : sql`${clock} - make_interval(secs => ${row.stoppedAgoMs / 1000})`
  const result = await db.execute<{ heartbeat_on: Date | string }>(sql`
    insert into ${sql.identifier(bossSchema)}.instance
      (id, host, pid, version, node_version, heartbeat_seconds, supervise,
       schedule, migrate, persist_queue_stats, persist_warnings,
       heartbeat_on, stopped_on)
    values (${randomUUID()}::uuid, 'h', 1, 'v', 'n', ${row.seconds}, false,
       ${row.schedule}, false, false, false,
       ${clock} - make_interval(secs => ${row.heartbeatAgoMs / 1000}), ${stopped})
    returning heartbeat_on`)
  return new Date(result.rows[0]?.heartbeat_on ?? Number.NaN)
}

const live = (
  heartbeatAgoMs: number,
  stoppedAgoMs: number | null = null,
  overrides: Partial<InstanceRow> = {},
): InstanceRow => ({
  schedule: true,
  seconds: 30,
  heartbeatAgoMs,
  stoppedAgoMs,
  ...overrides,
})

const state = () => schedulerState(db, { bossSchema })

describe('schedulerState', () => {
  test('S1: no instance is not alive and has no heartbeat', async () => {
    expect(await state()).toEqual({ alive: false, lastHeartbeat: null })
  })

  test('S2: a scheduling instance with a heartbeat within its interval is alive', async () => {
    const heartbeat = await addInstance(live(10_000))
    expect(await state()).toEqual({ alive: true, lastHeartbeat: heartbeat })
  })

  test('S3: alive up to three intervals by the database clock, as pg-boss counts it, whatever the app clock says', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2035-01-01T00:00:00Z'))
    try {
      await addInstance(live(75_000))
      expect((await state()).alive).toBe(true)
      await db.execute(sql`delete from ${sql.identifier(bossSchema)}.instance`)
      await addInstance(live(80_000))
      expect((await state()).alive).toBe(true)
      await db.execute(sql`delete from ${sql.identifier(bossSchema)}.instance`)
      await addInstance(live(91_000))
      expect((await state()).alive).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  test('S4: an instance that does not schedule is ignored', async () => {
    await addInstance(live(1_000, null, { schedule: false }))
    expect(await state()).toEqual({ alive: false, lastHeartbeat: null })
  })

  test('S5: a crashed instance (stopped_on null, old heartbeat) is not alive', async () => {
    const heartbeat = await addInstance(live(24 * 60 * 60 * 1000))
    expect(await state()).toEqual({ alive: false, lastHeartbeat: heartbeat })
  })

  test('S6: a stopped instance with a fresh heartbeat is not alive', async () => {
    const heartbeat = await addInstance(live(5_000, 1_000))
    expect(await state()).toEqual({ alive: false, lastHeartbeat: heartbeat })
  })

  test('S7: one live instance among stale ones is alive, with the newest heartbeat', async () => {
    await addInstance(live(3_600_000))
    const newest = await addInstance(live(5_000))
    await addInstance(live(24 * 3_600_000))
    expect(await state()).toEqual({ alive: true, lastHeartbeat: newest })
  })

  test('S8: a real PgBoss started with schedule: true is alive, and stopped is not', async () => {
    const boss = new PgBoss({
      connectionString: url,
      schema: bossSchema,
      migrate: false,
      supervise: false,
      schedule: true,
    })
    boss.on('error', () => undefined)
    await boss.start()
    try {
      const running = await state()
      expect(running.alive).toBe(true)
      expect(running.lastHeartbeat).toBeInstanceOf(Date)
    } finally {
      await boss.stop({ graceful: false })
    }
    const stopped = await state()
    expect(stopped.alive).toBe(false)
    expect(stopped.lastHeartbeat).toBeInstanceOf(Date)
  })
})

describe('registeredSchedules', () => {
  test('Q1: registered schedules lists name, key, kind, cron and timezone', async () => {
    const boss = new PgBoss({
      connectionString: url,
      schema: bossSchema,
      migrate: false,
      supervise: false,
      schedule: false,
      registerInstance: false,
    })
    boss.on('error', () => undefined)
    await boss.start()
    try {
      await boss.createQueue('a')
      await boss.createQueue('b')
      await boss.schedule('a', '0 * * * *', {})
      await boss.schedule(
        'b',
        '0 3 * * *',
        {},
        { key: 'k', tz: 'Europe/Paris' },
      )
      expect(await registeredSchedules(db, { bossSchema })).toEqual([
        {
          name: 'a',
          key: '',
          kind: 'cron',
          cron: '0 * * * *',
          timezone: 'UTC',
        },
        {
          name: 'b',
          key: 'k',
          kind: 'cron',
          cron: '0 3 * * *',
          timezone: 'Europe/Paris',
        },
      ])
    } finally {
      await boss.stop({ graceful: false })
    }
  })
})
