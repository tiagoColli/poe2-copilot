import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, test } from 'vitest'
import type { Db } from './client.ts'
import {
  EVENT_RETENTION_DAYS,
  getRun,
  purgeRunEvents,
  runHealth,
  runsBetween,
} from './ingest-runs.ts'
import { ingestEvents, ingestRuns } from './schema/index.ts'
import { testConfig } from './test-databases.ts'
import { createTestDb, withRollback } from './testing.ts'

const handle = createTestDb(testConfig())
const { db } = handle

afterAll(async () => {
  await handle.close()
})

let job = ''
beforeEach(() => {
  job = `noop-${randomUUID()}`
})

const T0 = Date.UTC(2026, 0, 1)
const MINUTE = 60_000
const at = (minutes: number) => new Date(T0 + minutes * MINUTE)
const NOW = at(24 * 60)

type Kind =
  'ok' | 'failed' | 'expired' | 'running' | 'stale' | 'queued' | 'queuedStale'
type RunInsert = typeof ingestRuns.$inferInsert

function runValues(kind: Kind, startedAt: Date): Partial<RunInsert> {
  switch (kind) {
    case 'ok':
      return { status: 'succeeded', finishedAt: startedAt }
    case 'failed':
      return { status: 'failed', finishedAt: startedAt }
    case 'expired':
      return { status: 'expired', finishedAt: startedAt }
    case 'running':
      return { status: 'running', expiresAt: new Date(NOW.getTime() + 1) }
    case 'stale':
      return { status: 'running', expiresAt: NOW }
    case 'queued':
      return {
        status: 'queued',
        attempt: 0,
        expiresAt: new Date(NOW.getTime() + 1),
      }
    case 'queuedStale':
      return { status: 'queued', attempt: 0, expiresAt: NOW }
  }
}

async function insertRun(
  tx: Db,
  kind: Kind,
  overrides: Partial<RunInsert> = {},
): Promise<string> {
  const startedAt = overrides.startedAt ?? at(0)
  const values: RunInsert = {
    jobId: randomUUID(),
    job,
    trigger: 'cron',
    status: 'succeeded',
    attempt: 1,
    startedAt,
    expiresAt: new Date(startedAt.getTime() + 15 * MINUTE),
    ...runValues(kind, startedAt),
    ...overrides,
  }
  const [row] = await tx
    .insert(ingestRuns)
    .values(values)
    .returning({ id: ingestRuns.id })
  if (row === undefined) throw new Error('run not inserted')
  return row.id
}

async function sequence(
  tx: Db,
  kinds: readonly Kind[],
  {
    sameTime = false,
    ...overrides
  }: Partial<RunInsert> & { sameTime?: boolean } = {},
): Promise<string[]> {
  const ids: string[] = []
  for (const [i, kind] of kinds.entries()) {
    const startedAt = at(sameTime ? 60 : 60 + i * 60)
    ids.push(await insertRun(tx, kind, { startedAt, ...overrides }))
  }
  return ids
}

async function insertEvent(
  tx: Db,
  runId: string,
  time: Date,
  message = 'm',
): Promise<string> {
  const [row] = await tx
    .insert(ingestEvents)
    .values({ runId, time, level: 'info', step: 's', message })
    .returning({ id: ingestEvents.id })
  if (row === undefined) throw new Error('event not inserted')
  return row.id
}

describe('tables', () => {
  test('the migrated test database has ingest_runs and ingest_events with their checks', async () => {
    await withRollback(db, async tx => {
      const id = await insertRun(tx, 'ok')
      await insertEvent(tx, id, at(1))

      const refused = [
        () => insertRun(tx, 'ok', { trigger: 'nope' as never }),
        () => insertRun(tx, 'ok', { status: 'abandoned' as never }),
        () => insertRun(tx, 'ok', { jobId: null }),
        () => insertRun(tx, 'ok', { parentRunId: id, jobId: null }),
        () => insertRun(tx, 'ok', { source: '' }),
        () => insertRun(tx, 'ok', { dataset: '' }),
        () => insertRun(tx, 'ok', { runKey: '' }),
        () =>
          tx.insert(ingestEvents).values({
            runId: id,
            time: at(1),
            level: 'fatal' as never,
            step: 's',
            message: 'm',
          }),
      ]
      for (const attempt of refused) {
        await expect(
          tx.transaction(async () => {
            await attempt()
          }),
        ).rejects.toMatchObject({ cause: { code: '23514' } })
      }

      await tx.delete(ingestRuns).where(eq(ingestRuns.id, id))
      expect(
        await tx.select().from(ingestEvents).where(eq(ingestEvents.runId, id)),
      ).toEqual([])
    })
  })
})

describe('runHealth', () => {
  const streaks: [string, Kind[], number, number | null][] = [
    ['ok, failed, failed', ['ok', 'failed', 'failed'], 2, 0],
    ['ok, ok, failed', ['ok', 'ok', 'failed'], 1, 1],
    ['ok, failed, ok, failed', ['ok', 'failed', 'ok', 'failed'], 1, 2],
    ['failed, failed with no success', ['failed', 'failed'], 2, null],
    ['failed, ok', ['failed', 'ok'], 0, 1],
    ['ok, failed, running', ['ok', 'failed', 'running'], 1, 0],
    ['ok, running past expires_at', ['ok', 'stale'], 1, 0],
    ['ok, expired, failed', ['ok', 'expired', 'failed'], 2, 0],
    ['ok, queued', ['ok', 'queued'], 0, 0],
    ['ok, queued past expires_at', ['ok', 'queuedStale'], 1, 0],
  ]

  test.each(streaks)(
    '%s gives %i failures in a row',
    async (_name, kinds, failures, success) => {
      await withRollback(db, async tx => {
        const ids = await sequence(tx, kinds)

        const [row, ...rest] = await runHealth(tx, { now: NOW, job })

        expect(rest).toEqual([])
        expect(row?.failuresInRow).toBe(failures)
        expect(row?.lastRun.id).toBe(ids.at(-1))
        expect(row?.lastSuccess?.id ?? null).toBe(
          success === null ? null : ids[success],
        )
      })
    },
  )

  test('runHealth gives last run, last success and failures in a row per job, source and dataset', async () => {
    await withRollback(db, async tx => {
      const ninja = await sequence(tx, ['ok', 'failed'], { source: 'ninja' })
      const plain = await sequence(tx, ['failed'])
      const mods = await sequence(tx, ['ok', 'stale'], { dataset: 'mods' })
      await sequence(tx, ['ok'], { job: `${job}-other` })

      const rows = await runHealth(tx, { now: NOW, job })

      expect(
        rows.map(r => ({
          key: [r.job, r.source, r.dataset],
          last: r.lastRun.id,
          lastStatus: r.lastRun.status,
          success: r.lastSuccess?.id ?? null,
          failures: r.failuresInRow,
        })),
      ).toEqual([
        {
          key: [job, null, null],
          last: plain[0],
          lastStatus: 'failed',
          success: null,
          failures: 1,
        },
        {
          key: [job, null, 'mods'],
          last: mods[1],
          lastStatus: 'abandoned',
          success: mods[0],
          failures: 1,
        },
        {
          key: [job, 'ninja', null],
          last: ninja[1],
          lastStatus: 'failed',
          success: ninja[0],
          failures: 1,
        },
      ])
      expect(
        await runHealth(tx, { now: NOW, job, source: 'ninja' }),
      ).toHaveLength(1)
      expect(
        (await runHealth(tx, { now: NOW, job, source: null })).map(r => [
          r.source,
          r.dataset,
        ]),
      ).toEqual([
        [null, null],
        [null, 'mods'],
      ])
    })
  })

  test('failures in a row are counted per job: two jobs on one source do not mix', async () => {
    await withRollback(db, async tx => {
      const source = `src-${randomUUID()}`
      const a = `${job}-a`
      const b = `${job}-b`
      const aOk = await insertRun(tx, 'ok', {
        job: a,
        source,
        startedAt: at(60),
      })
      await insertRun(tx, 'failed', { job: b, source, startedAt: at(120) })
      await insertRun(tx, 'failed', { job: a, source, startedAt: at(180) })
      const bLast = await insertRun(tx, 'failed', {
        job: b,
        source,
        startedAt: at(240),
      })

      const rows = await runHealth(tx, { now: NOW, source })

      expect(
        rows.map(r => [r.job, r.lastSuccess?.id ?? null, r.failuresInRow]),
      ).toEqual([
        [a, aOk, 1],
        [b, null, 2],
      ])
      expect(rows[1]?.lastRun.id).toBe(bLast)
    })
  })

  test.each(['ascending', 'descending'])(
    'runs with the same started_at are ordered by id, inserted in %s id order',
    async order => {
      await withRollback(db, async tx => {
        const ids = [randomUUID(), randomUUID(), randomUUID()].sort()
        const kinds: Kind[] = ['ok', 'ok', 'failed']
        const rows = kinds.map((kind, i) => ({ kind, id: ids[i] }))
        if (order === 'descending') rows.reverse()
        for (const row of rows) {
          await insertRun(tx, row.kind, { id: row.id, startedAt: at(60) })
        }

        const [health] = await runHealth(tx, { now: NOW, job })

        expect(health?.lastRun.id).toBe(ids[2])
        expect(health?.lastSuccess?.id).toBe(ids[1])
        expect(health?.failuresInRow).toBe(1)
      })
    },
  )

  test('failures after a success with the same started_at count by id', async () => {
    await withRollback(db, async tx => {
      await sequence(tx, ['failed', 'failed', 'ok'], { sameTime: true })
      expect((await runHealth(tx, { now: NOW, job }))[0]?.failuresInRow).toBe(0)
    })
  })

  test('child runs count under their own dataset, not under the parent', async () => {
    await withRollback(db, async tx => {
      const [parent] = await sequence(tx, ['ok'])
      await insertRun(tx, 'failed', {
        parentRunId: parent,
        jobId: null,
        dataset: 'mods',
        startedAt: at(61),
      })

      const rows = await runHealth(tx, { now: NOW, job })

      expect(rows.map(r => [r.dataset, r.failuresInRow])).toEqual([
        [null, 0],
        ['mods', 1],
      ])
    })
  })

  test('an empty log gives no rows', async () => {
    await withRollback(db, async tx => {
      expect(await runHealth(tx, { now: NOW, job })).toEqual([])
    })
  })
})

describe('runsBetween', () => {
  test('runsBetween returns runs in [from, to) newest first with filters', async () => {
    await withRollback(db, async tx => {
      const atFrom = await insertRun(tx, 'ok', { startedAt: at(60) })
      const middle = await insertRun(tx, 'failed', {
        startedAt: at(90),
        trigger: 'cli',
        startedBy: 'tiago',
      })
      await insertRun(tx, 'ok', { startedAt: at(120) })
      await insertRun(tx, 'ok', { startedAt: at(59) })

      const between = await runsBetween(tx, {
        from: at(60),
        to: at(120),
        now: NOW,
        job,
      })

      expect(between.map(r => r.id)).toEqual([middle, atFrom])
      expect(
        (
          await runsBetween(tx, {
            from: at(0),
            to: at(200),
            now: NOW,
            job,
            trigger: 'cli',
          })
        ).map(r => r.id),
      ).toEqual([middle])
      expect(
        (
          await runsBetween(tx, {
            from: at(0),
            to: at(200),
            now: NOW,
            job,
            status: 'failed',
          })
        ).map(r => r.id),
      ).toEqual([middle])
    })
  })

  test('children are left out unless asked for', async () => {
    await withRollback(db, async tx => {
      const parent = await insertRun(tx, 'ok', { startedAt: at(60) })
      const child = await insertRun(tx, 'ok', {
        parentRunId: parent,
        jobId: null,
        dataset: 'mods',
        startedAt: at(61),
      })
      const window = { from: at(0), to: at(200), now: NOW, job }

      expect((await runsBetween(tx, window)).map(r => r.id)).toEqual([parent])
      expect(
        (await runsBetween(tx, { ...window, includeChildren: true })).map(
          r => r.id,
        ),
      ).toEqual([child, parent])
    })
  })

  test('status abandoned filters on the shown status', async () => {
    await withRollback(db, async tx => {
      const stale = await insertRun(tx, 'stale', { startedAt: at(60) })
      const live = await insertRun(tx, 'running', { startedAt: at(61) })
      const window = { from: at(0), to: at(200), now: NOW, job }

      const abandoned = await runsBetween(tx, {
        ...window,
        status: 'abandoned',
      })
      const running = await runsBetween(tx, { ...window, status: 'running' })

      expect(abandoned.map(r => [r.id, r.status])).toEqual([
        [stale, 'abandoned'],
      ])
      expect(running.map(r => [r.id, r.status])).toEqual([[live, 'running']])
    })
  })

  test('a queued run past expires_at shows as abandoned', async () => {
    await withRollback(db, async tx => {
      const stale = await insertRun(tx, 'queuedStale', { startedAt: at(60) })
      const waiting = await insertRun(tx, 'queued', { startedAt: at(61) })
      const window = { from: at(0), to: at(200), now: NOW, job }

      const abandoned = await runsBetween(tx, {
        ...window,
        status: 'abandoned',
      })
      const queued = await runsBetween(tx, { ...window, status: 'queued' })

      expect(abandoned.map(r => [r.id, r.status])).toEqual([
        [stale, 'abandoned'],
      ])
      expect(queued.map(r => [r.id, r.status])).toEqual([[waiting, 'queued']])
      expect((await getRun(tx, stale, NOW))?.run.status).toBe('abandoned')
      expect((await getRun(tx, waiting, NOW))?.run.status).toBe('queued')
    })
  })

  test('queued runs with the same started_at come back newest id first', async () => {
    await withRollback(db, async tx => {
      const ids = await sequence(tx, ['queued', 'queued', 'queued'], {
        sameTime: true,
      })
      const between = await runsBetween(tx, {
        from: at(0),
        to: at(200),
        now: NOW,
        job,
      })
      expect(between.map(r => r.id)).toEqual(ids.toSorted().reverse())
    })
  })

  test('a null source or dataset filter matches null', async () => {
    await withRollback(db, async tx => {
      const none = await insertRun(tx, 'ok', { startedAt: at(60) })
      const ninja = await insertRun(tx, 'ok', {
        startedAt: at(61),
        source: 'ninja',
        dataset: 'items',
      })
      const window = { from: at(0), to: at(200), now: NOW, job }

      expect(
        (await runsBetween(tx, { ...window, source: null })).map(r => r.id),
      ).toEqual([none])
      expect(
        (await runsBetween(tx, { ...window, dataset: 'items' })).map(r => r.id),
      ).toEqual([ninja])
    })
  })

  test('the job filter keeps only that job', async () => {
    await withRollback(db, async tx => {
      const mine = await insertRun(tx, 'ok', { startedAt: at(60) })
      await insertRun(tx, 'ok', { job: `${job}-other`, startedAt: at(61) })

      const runs = await runsBetween(tx, {
        from: at(0),
        to: at(200),
        now: NOW,
        job,
      })

      expect(runs.map(r => r.id)).toEqual([mine])
    })
  })

  test.each(['ascending', 'descending'])(
    'runs with the same started_at come newest id first, inserted in %s id order',
    async order => {
      await withRollback(db, async tx => {
        const ids = [randomUUID(), randomUUID()].sort()
        const inserted = order === 'ascending' ? ids : [...ids].reverse()
        for (const id of inserted) {
          await insertRun(tx, 'ok', { id, startedAt: at(60) })
        }

        const runs = await runsBetween(tx, {
          from: at(0),
          to: at(200),
          now: NOW,
          job,
        })

        expect(runs.map(r => r.id)).toEqual([ids[1], ids[0]])
      })
    },
  )

  test('limit keeps the newest runs', async () => {
    await withRollback(db, async tx => {
      const ids = await sequence(tx, ['ok', 'ok', 'ok'])
      const newest = await runsBetween(tx, {
        from: at(0),
        to: at(1000),
        now: NOW,
        job,
        limit: 2,
      })
      expect(newest.map(r => r.id)).toEqual([ids[2], ids[1]])
    })
  })
})

describe('getRun', () => {
  test('getRun returns the run with its events in order and its child runs', async () => {
    await withRollback(db, async tx => {
      const parent = await insertRun(tx, 'stale', { startedAt: at(60) })
      const second = await insertRun(tx, 'ok', {
        parentRunId: parent,
        jobId: null,
        dataset: 'b',
        startedAt: at(62),
      })
      const first = await insertRun(tx, 'ok', {
        parentRunId: parent,
        jobId: null,
        dataset: 'a',
        startedAt: at(61),
      })
      const e1 = await insertEvent(tx, parent, at(70), 'one')
      const e2 = await insertEvent(tx, parent, at(70), 'two')
      const e0 = await insertEvent(tx, parent, at(65), 'zero')
      await insertEvent(tx, first, at(66), 'child')

      const found = await getRun(tx, parent, NOW)

      expect(found?.run).toMatchObject({ id: parent, status: 'abandoned' })
      expect(found?.events.map(e => e.id)).toEqual([e0, e1, e2])
      expect(found?.children.map(c => c.id)).toEqual([first, second])
    })
  })

  test('getRun with eventLimit keeps the newest events in order and counts them all', async () => {
    await withRollback(db, async tx => {
      const run = await insertRun(tx, 'ok', { startedAt: at(60) })
      await insertEvent(tx, run, at(61), 'one')
      const e2 = await insertEvent(tx, run, at(62), 'two')
      const e3 = await insertEvent(tx, run, at(62), 'three')
      const e4 = await insertEvent(tx, run, at(63), 'four')

      const found = await getRun(tx, run, NOW, { eventLimit: 3 })

      expect(found?.events.map(e => e.id)).toEqual([e2, e3, e4])
      expect(found?.eventCount).toBe(4)
      expect((await getRun(tx, run, NOW))?.eventCount).toBe(4)
    })
  })

  test.each([
    { eventLimit: 5, kept: ['one', 'two'] },
    { eventLimit: 2, kept: ['one', 'two'] },
    { eventLimit: 0, kept: [] },
  ])(
    'getRun with eventLimit $eventLimit over 2 events keeps $kept and counts 2',
    async ({ eventLimit, kept }) => {
      await withRollback(db, async tx => {
        const run = await insertRun(tx, 'ok', { startedAt: at(60) })
        await insertEvent(tx, run, at(61), 'one')
        await insertEvent(tx, run, at(62), 'two')

        const found = await getRun(tx, run, NOW, { eventLimit })

        expect(found?.events.map(e => e.message)).toEqual(kept)
        expect(found?.eventCount).toBe(2)
      })
    },
  )

  test('getRun of an unknown id returns undefined', async () => {
    await withRollback(db, async tx => {
      expect(await getRun(tx, randomUUID(), NOW)).toBeUndefined()
    })
  })
})

describe('purgeRunEvents', () => {
  test('purgeRunEvents deletes events older than the cutoff and keeps every run', async () => {
    await withRollback(db, async tx => {
      const before = at(100)
      const run = await insertRun(tx, 'ok')
      const other = await insertRun(tx, 'ok')
      await insertEvent(tx, run, new Date(before.getTime() - 1), 'old')
      await insertEvent(tx, run, before, 'edge')
      await insertEvent(tx, run, new Date(before.getTime() + 1), 'new')
      await insertEvent(tx, other, at(1), 'only')

      expect(await purgeRunEvents(tx, before)).toBe(2)
      expect(
        (
          await tx
            .select()
            .from(ingestEvents)
            .where(inArray(ingestEvents.runId, [run, other]))
        )
          .map(e => e.message)
          .sort(),
      ).toEqual(['edge', 'new'])
      expect(
        await tx
          .select()
          .from(ingestRuns)
          .where(inArray(ingestRuns.id, [run, other])),
      ).toHaveLength(2)
      expect(await purgeRunEvents(tx, before)).toBe(0)
    })
  })

  test('events are kept 30 days', () => {
    expect(EVENT_RETENTION_DAYS).toBe(30)
  })
})
