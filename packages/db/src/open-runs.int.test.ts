import { randomUUID } from 'node:crypto'
import { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import type { Db } from './client.ts'
import { installJobSchema } from './jobs-schema.ts'
import { findActiveRun, isJobLive, type ActiveRunKey } from './open-runs.ts'
import { ingestRuns } from './schema/index.ts'
import { randomName, testConfig, testDatabaseUrl } from './test-databases.ts'
import { createTestDb, withRollback } from './testing.ts'

const url = testDatabaseUrl()
const handle = createTestDb(testConfig())
const { db } = handle
const bossSchema = randomName('pgboss_open')
let boss: PgBoss

const NOW = new Date(Date.UTC(2026, 0, 2))
const BEFORE = new Date(NOW.getTime() - 60_000)
const AFTER = new Date(NOW.getTime() + 60_000)

vi.setConfig({ testTimeout: 30_000 })

beforeAll(async () => {
  await installJobSchema(url, bossSchema)
  boss = new PgBoss({
    connectionString: url,
    schema: bossSchema,
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
  })
  await boss.start()
  for (const name of ['other', 'noop']) await boss.createQueue(name)
})

afterAll(async () => {
  await boss.stop({ graceful: false })
  await handle.pool.query(`drop schema if exists "${bossSchema}" cascade`)
  await handle.close()
})

type BossState =
  'created' | 'active' | 'retry' | 'failed' | 'completed' | 'gone'

type BossJob = { name: string; id: string }

async function bossJob(state: BossState, queue?: string): Promise<BossJob> {
  const name = queue ?? randomName('q')
  if (queue === undefined) {
    await boss.createQueue(
      name,
      state === 'retry'
        ? { retryLimit: 3, retryDelay: 3600 }
        : { retryLimit: 0 },
    )
  }
  const id = await boss.send(name, {})
  if (id === null) throw new Error('job not sent')
  if (state === 'gone') await boss.deleteJob(name, id)
  if (state === 'created' || state === 'gone') return { name, id }
  const [fetched] = await boss.fetch(name)
  if (fetched?.id !== id) throw new Error('fetched another job')
  if (state === 'retry' || state === 'failed') await boss.fail(name, id)
  if (state === 'completed') await boss.complete(name, id)
  return { name, id }
}

type RunInsert = typeof ingestRuns.$inferInsert

async function insertRun(tx: Db, values: Partial<RunInsert>): Promise<string> {
  const [row] = await tx
    .insert(ingestRuns)
    .values({
      jobId: randomUUID(),
      job: 'echo',
      trigger: 'cli',
      status: 'queued',
      attempt: 0,
      startedAt: BEFORE,
      expiresAt: AFTER,
      runKey: 'a',
      ...values,
    })
    .returning({ id: ingestRuns.id })
  if (row === undefined) throw new Error('run not inserted')
  return row.id
}

function keyFor(source: string, overrides: Partial<ActiveRunKey> = {}) {
  return {
    job: 'echo',
    source,
    dataset: 'echo',
    runKey: 'a',
    ...overrides,
  }
}

async function active(tx: Db, key: ActiveRunKey) {
  return findActiveRun(tx, { key, now: NOW, bossSchema })
}

type Row = {
  name: string
  run: Partial<RunInsert>
  state: BossState
  found: boolean
}

const rows: Row[] = [
  {
    name: 'F1 a queued run whose pg-boss job is created is active',
    run: { status: 'queued' },
    state: 'created',
    found: true,
  },
  {
    name: 'F2 a queued run whose pg-boss job is gone is not active',
    run: { status: 'queued' },
    state: 'gone',
    found: false,
  },
  {
    name: 'F3 a running run before expires_at whose pg-boss job is gone is active',
    run: { status: 'running', attempt: 1, expiresAt: AFTER },
    state: 'gone',
    found: true,
  },
  {
    name: 'F4 a running run past expires_at whose pg-boss job is gone is not active',
    run: { status: 'running', attempt: 1, expiresAt: NOW },
    state: 'gone',
    found: false,
  },
  {
    name: 'F5 a failed run whose pg-boss job waits for a retry is active',
    run: { status: 'failed', attempt: 1, finishedAt: BEFORE },
    state: 'retry',
    found: true,
  },
  {
    name: 'F6 a failed run whose pg-boss job failed is not active',
    run: { status: 'failed', attempt: 1, finishedAt: BEFORE },
    state: 'failed',
    found: false,
  },
  {
    name: 'F7 an expired run whose pg-boss job waits for a retry is active',
    run: { status: 'expired', attempt: 1, finishedAt: BEFORE },
    state: 'retry',
    found: true,
  },
  {
    name: 'F8 a succeeded run is not active',
    run: { status: 'succeeded', attempt: 1, finishedAt: BEFORE },
    state: 'completed',
    found: false,
  },
  {
    name: 'F13 a running run past expires_at whose pg-boss job is still active is active',
    run: { status: 'running', attempt: 1, expiresAt: NOW },
    state: 'active',
    found: true,
  },
]

async function insertFor(
  tx: Db,
  source: string,
  job: BossJob,
  run: Partial<RunInsert> = {},
): Promise<string> {
  return insertRun(tx, {
    source,
    dataset: 'echo',
    job: job.name,
    jobId: job.id,
    ...run,
  })
}

describe('findActiveRun', () => {
  test.each(rows)('$name', async ({ run, state, found }) => {
    const source = randomName('src')
    const job = await bossJob(state)
    await withRollback(db, async tx => {
      const id = await insertFor(tx, source, job, run)
      expect(await active(tx, keyFor(source))).toEqual(
        found ? { runId: id, jobId: job.id } : undefined,
      )
    })
  })

  test('F9 a run with another run key is not the same run', async () => {
    const source = randomName('src')
    const job = await bossJob('created')
    await withRollback(db, async tx => {
      await insertFor(tx, source, job, { runKey: 'b' })
      expect(await active(tx, keyFor(source))).toBeUndefined()
      expect(await active(tx, keyFor(source, { runKey: 'b' }))).toMatchObject({
        jobId: job.id,
      })
    })
  })

  test('F9b a run without a run key matches only a start without one', async () => {
    const source = randomName('src')
    const job = await bossJob('created')
    await withRollback(db, async tx => {
      await insertFor(tx, source, job, { runKey: null })
      expect(await active(tx, keyFor(source))).toBeUndefined()
      expect(await active(tx, keyFor(source, { runKey: null }))).toMatchObject({
        jobId: job.id,
      })
    })
  })

  test('F10 a running child run is not active', async () => {
    const source = randomName('src')
    const job = await bossJob('completed')
    await withRollback(db, async tx => {
      const parent = await insertFor(tx, source, job, {
        status: 'succeeded',
        attempt: 1,
      })
      await insertRun(tx, {
        source,
        dataset: 'child',
        job: job.name,
        parentRunId: parent,
        jobId: null,
        status: 'running',
        attempt: 1,
      })
      expect(
        await active(tx, keyFor(source, { job: job.name, dataset: 'child' })),
      ).toBeUndefined()
    })
  })

  test('F11 without source and dataset the key is the job name', async () => {
    const job = await bossJob('created', 'noop')
    await withRollback(db, async tx => {
      const id = await insertRun(tx, {
        job: 'noop',
        source: null,
        dataset: null,
        jobId: job.id,
        runKey: null,
      })
      const bare = { source: null, dataset: null, runKey: null }
      expect(await active(tx, { ...bare, job: 'other' })).toBeUndefined()
      expect(await active(tx, { ...bare, job: 'noop' })).toEqual({
        runId: id,
        jobId: job.id,
      })
    })
  })

  test('F12 of several active runs with the same started_at, the largest id wins', async () => {
    const source = randomName('src')
    const queued = await bossJob('created')
    const running = await bossJob('gone')
    const retrying = await bossJob('retry')
    await withRollback(db, async tx => {
      const ids = [
        await insertFor(tx, source, queued),
        await insertFor(tx, source, running, { status: 'running', attempt: 1 }),
        await insertFor(tx, source, retrying, { status: 'failed', attempt: 1 }),
      ]
      const found = await active(tx, keyFor(source))
      expect(found?.runId).toBe(ids.toSorted().at(-1))
    })
  })

  test('F14 two jobs on the same source and dataset share the key', async () => {
    const source = randomName('src')
    const job = await bossJob('created')
    await withRollback(db, async tx => {
      const id = await insertFor(tx, source, job)
      expect(await active(tx, keyFor(source, { job: 'another-job' }))).toEqual({
        runId: id,
        jobId: job.id,
      })
    })
  })

  test('F17 a run on the same source with another dataset is not the same run', async () => {
    const source = randomName('src')
    const job = await bossJob('created')
    await withRollback(db, async tx => {
      await insertFor(tx, source, job)
      expect(
        await active(tx, keyFor(source, { dataset: 'other' })),
      ).toBeUndefined()
      expect(await active(tx, keyFor(source))).toMatchObject({ jobId: job.id })
    })
  })

  test('F18 a run on another source with the same dataset is not the same run', async () => {
    const source = randomName('src')
    const job = await bossJob('created')
    await withRollback(db, async tx => {
      await insertFor(tx, source, job)
      expect(await active(tx, keyFor(randomName('src')))).toBeUndefined()
      expect(await active(tx, keyFor(source))).toMatchObject({ jobId: job.id })
    })
  })

  test('F15 pg-boss job states are the ones the active rule was written for', async () => {
    const { rows } = await handle.pool.query<{ state: string }>(
      `select unnest(enum_range(null::"${bossSchema}".job_state))::text as state`,
    )
    expect(new Set(rows.map(r => r.state))).toEqual(
      new Set([
        'created',
        'retry',
        'active',
        'completed',
        'cancelled',
        'failed',
      ]),
    )
  })

  test.each([
    ['created', true],
    ['retry', true],
    ['active', true],
    ['failed', false],
    ['completed', false],
    ['gone', false],
  ] as const)(
    'F16 isJobLive of a %s pg-boss job is %s',
    async (state, live) => {
      const job = await bossJob(state)
      expect(
        await isJobLive(db, { name: job.name, jobId: job.id, bossSchema }),
      ).toBe(live)
    },
  )
})
