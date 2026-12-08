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
const T = new Date('2026-12-07T12:00:00.000Z')
const ago = (ms: number) => new Date(T.getTime() - ms)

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
  heartbeat: Date
  stopped: Date | null
}

async function addInstance(row: InstanceRow): Promise<void> {
  await db.execute(sql`
    insert into ${sql.identifier(bossSchema)}.instance
      (id, host, pid, version, node_version, heartbeat_seconds, supervise,
       schedule, migrate, persist_queue_stats, persist_warnings,
       heartbeat_on, stopped_on)
    values (${randomUUID()}::uuid, 'h', 1, 'v', 'n', ${row.seconds}, false,
       ${row.schedule}, false, false, false,
       ${row.heartbeat}::timestamptz, ${row.stopped}::timestamptz)`)
}

const live = (
  heartbeat: Date,
  stopped: Date | null = null,
  overrides: Partial<InstanceRow> = {},
): InstanceRow => ({
  schedule: true,
  seconds: 30,
  heartbeat,
  stopped,
  ...overrides,
})

describe('schedulerState', () => {
  test('S1: no instance is not alive and has no heartbeat', async () => {
    expect(await schedulerState(db, { bossSchema, now: T })).toEqual({
      alive: false,
      lastHeartbeat: null,
    })
  })

  test('S2: a scheduling instance with a heartbeat within twice its interval is alive', async () => {
    await addInstance(live(ago(10_000)))
    expect(await schedulerState(db, { bossSchema, now: T })).toEqual({
      alive: true,
      lastHeartbeat: ago(10_000),
    })
  })

  test('S3: the boundary at twice the interval is inclusive', async () => {
    await addInstance(live(ago(60_000)))
    expect((await schedulerState(db, { bossSchema, now: T })).alive).toBe(true)
    await db.execute(sql`delete from ${sql.identifier(bossSchema)}.instance`)
    await addInstance(live(ago(60_001)))
    expect((await schedulerState(db, { bossSchema, now: T })).alive).toBe(false)
  })

  test('S4: an instance that does not schedule is ignored', async () => {
    await addInstance(live(ago(1_000), null, { schedule: false }))
    expect(await schedulerState(db, { bossSchema, now: T })).toEqual({
      alive: false,
      lastHeartbeat: null,
    })
  })

  test('S5: a crashed instance (stopped_on null, old heartbeat) is not alive', async () => {
    const day = 24 * 60 * 60 * 1000
    await addInstance(live(ago(day)))
    expect(await schedulerState(db, { bossSchema, now: T })).toEqual({
      alive: false,
      lastHeartbeat: ago(day),
    })
  })

  test('S6: a stopped instance with a fresh heartbeat is not alive', async () => {
    await addInstance(live(ago(5_000), ago(1_000)))
    expect(await schedulerState(db, { bossSchema, now: T })).toEqual({
      alive: false,
      lastHeartbeat: ago(5_000),
    })
  })

  test('S7: one live instance among stale ones is alive, with the newest heartbeat', async () => {
    await addInstance(live(ago(3_600_000)))
    await addInstance(live(ago(5_000)))
    await addInstance(live(ago(24 * 3_600_000)))
    expect(await schedulerState(db, { bossSchema, now: T })).toEqual({
      alive: true,
      lastHeartbeat: ago(5_000),
    })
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
      const running = await schedulerState(db, { bossSchema, now: new Date() })
      expect(running.alive).toBe(true)
      expect(running.lastHeartbeat).toBeInstanceOf(Date)
    } finally {
      await boss.stop({ graceful: false })
    }
    const stopped = await schedulerState(db, { bossSchema, now: new Date() })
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
