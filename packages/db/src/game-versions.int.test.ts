import { createLogger, type Logger } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { createDb, type Db, type DbHandle } from './client.ts'
import {
  ensureGameVersion,
  newestGameVersion,
  setGameVersion,
} from './game-versions.ts'
import { migrateDatabase } from './migrate.ts'
import { NoGameVersionError, ReferenceDataError } from './reference-error.ts'
import { gameVersions } from './schema/index.ts'
import {
  createDatabase,
  dropDatabase,
  randomName,
  testConfig,
  testDatabaseUrl,
  urlForDatabase,
} from './test-databases.ts'
import { createTestDb, withRollback } from './testing.ts'

vi.setConfig({ testTimeout: 30_000 })

const handle = createTestDb(testConfig())
const other = createTestDb(testConfig())
const { db } = handle

afterAll(async () => {
  await handle.close()
  await other.close()
})

const T = Date.parse('2026-05-26T00:00:00Z')
const day = 86_400_000
const dec11 = new Date('2026-12-11T00:00:00Z')
const dec12 = new Date('2026-12-12T00:00:00Z')
const longAgo = new Date('2000-01-01T00:00:00Z')

function at(offset: number): Date {
  return new Date(T + offset)
}

function logger(): { log: Logger; out: Capture } {
  const out = capture()
  const log = createLogger(
    { level: 'info', nodeEnv: 'test', secrets: {} },
    out.stream,
  )
  return { log, out }
}

const quiet = logger().log

async function stored(tx: Db, version: string) {
  const [row] = await tx
    .select()
    .from(gameVersions)
    .where(eq(gameVersions.version, version))
  return row
}

async function backdate(tx: Db): Promise<void> {
  await tx.execute(
    sql`update ${gameVersions} set updated_at = ${longAgo.toISOString()}`,
  )
}

function warnings(out: Capture) {
  return out.lines().filter(line => line['level'] === 40)
}

function failingCommit(tx: Db): Db {
  const transaction: Db['transaction'] = (run, config) =>
    tx.transaction(async inner => {
      await run(inner)
      throw new Error('commit failed')
    }, config)
  return Object.assign(Object.create(tx) as Db, { transaction })
}

describe('ensureGameVersion', () => {
  test('ensureGameVersion creates a missing version with an estimated date', async () => {
    await withRollback(db, async tx => {
      const result = await ensureGameVersion(tx, '0.5.5.10', {
        releasedAt: at(0),
        estimated: true,
        log: quiet,
      })
      expect(result).toMatchObject({
        outcome: 'created',
        parsed: { version: '0.5.5', kind: 'build', label: '0.5.5.10' },
        requestedAt: at(0),
        neighboursMoved: [],
      })
      expect(result.movedTo).toBeUndefined()
      expect(await stored(tx, '0.5.5')).toMatchObject({
        id: result.gameVersion.id,
        releasedAt: at(0),
        releasedAtEstimated: true,
      })
    })
  })

  test('two sources naming the same version give one row and no write on the second', async () => {
    await withRollback(db, async tx => {
      await ensureGameVersion(tx, '0.5.5.10', {
        releasedAt: at(0),
        estimated: true,
        log: quiet,
      })
      await backdate(tx)
      const before = await stored(tx, '0.5.5')
      for (const label of ['0.5.5', '0.5.5h Patch Notes']) {
        const again = await ensureGameVersion(tx, label, {
          releasedAt: at(3 * day),
          estimated: true,
          log: quiet,
        })
        expect(again.outcome).toBe('unchanged')
        expect(again.gameVersion).toEqual(before)
      }
      expect(await stored(tx, '0.5.5')).toEqual(before)
      expect(
        await tx
          .select()
          .from(gameVersions)
          .where(eq(gameVersions.version, '0.5.5')),
      ).toHaveLength(1)
    })
  })

  test('a patch note’s date replaces an estimated date and marks it confirmed', async () => {
    await withRollback(db, async tx => {
      await ensureGameVersion(tx, '0.5.5.10', {
        releasedAt: at(0),
        estimated: true,
        log: quiet,
      })
      const result = await ensureGameVersion(tx, '0.5.5 Patch Notes', {
        releasedAt: at(day),
        estimated: false,
        log: quiet,
      })
      expect(result.outcome).toBe('confirmed')
      expect(await stored(tx, '0.5.5')).toMatchObject({
        releasedAt: at(day),
        releasedAtEstimated: false,
      })
    })
  })

  test('an importer never changes a confirmed date, and logs a warning when it tries', async () => {
    await withRollback(db, async tx => {
      await setGameVersion(tx, '0.5.5', at(0), quiet)
      await backdate(tx)
      const before = await stored(tx, '0.5.5')
      const { log, out } = logger()
      const result = await ensureGameVersion(tx, '0.5.5 Patch Notes', {
        releasedAt: at(day),
        estimated: false,
        log,
      })
      expect(result.outcome).toBe('unchanged')
      expect(await stored(tx, '0.5.5')).toEqual(before)
      expect(warnings(out)).toEqual([
        expect.objectContaining({
          version: '0.5.5',
          requestedAt: at(day).toISOString(),
          storedAt: at(0).toISOString(),
          msg: 'a confirmed release date is never changed by an importer',
        }),
      ])
    })
  })

  test('an estimate for a confirmed version changes nothing and logs nothing', async () => {
    await withRollback(db, async tx => {
      await setGameVersion(tx, '0.5.5', at(0), quiet)
      await backdate(tx)
      const before = await stored(tx, '0.5.5')
      const { log, out } = logger()
      const result = await ensureGameVersion(tx, '0.5.5.10', {
        releasedAt: at(day),
        estimated: true,
        log,
      })
      expect(result.outcome).toBe('unchanged')
      expect(await stored(tx, '0.5.5')).toEqual(before)
      expect(out.lines()).toEqual([])
    })
  })

  test('RePoE’s 0.5.5 after a confirmed 1.0.0 is dated just before 1.0.0 and logged', async () => {
    await withRollback(db, async tx => {
      await setGameVersion(tx, '1.0.0', dec11, quiet)
      const { log, out } = logger()
      const result = await ensureGameVersion(tx, '0.5.5.10', {
        releasedAt: dec12,
        estimated: true,
        log,
      })
      const expected = new Date(dec11.getTime() - 1)
      expect(result).toMatchObject({
        outcome: 'created',
        requestedAt: dec12,
        movedTo: expected,
      })
      expect(await stored(tx, '0.5.5')).toMatchObject({
        releasedAt: expected,
        releasedAtEstimated: true,
      })
      expect(warnings(out)).toEqual([
        expect.objectContaining({
          version: '0.5.5',
          requestedAt: dec12.toISOString(),
          storedAt: expected.toISOString(),
          neighbour: '1.0.0',
        }),
      ])
    })
  })

  test('two tree tags published on the same instant get distinct dates in version order', async () => {
    await withRollback(db, async tx => {
      for (const label of ['0.5.2', '0.4.0']) {
        await ensureGameVersion(tx, label, {
          releasedAt: at(0),
          estimated: true,
          log: quiet,
        })
      }
      expect((await stored(tx, '0.5.2'))?.releasedAt).toEqual(at(0))
      expect((await stored(tx, '0.4.0'))?.releasedAt).toEqual(at(-1))
    })
  })

  test('a confirmed date out of order with a confirmed neighbour is refused, naming both versions', async () => {
    await withRollback(db, async tx => {
      await setGameVersion(tx, '1.0.0', dec11, quiet)
      await backdate(tx)
      const before = await tx.select().from(gameVersions)
      const attempt = ensureGameVersion(tx, '0.5.5 Patch Notes', {
        releasedAt: dec12,
        estimated: false,
        log: quiet,
      })
      await expect(attempt).rejects.toThrow(ReferenceDataError)
      await expect(attempt).rejects.toThrow(/0\.5\.5.*1\.0\.0 \(confirmed/)
      expect(await tx.select().from(gameVersions)).toEqual(before)
    })
  })

  test('the 1.0 patch note confirms 1.0.0 after RePoE estimated 0.5.5 later, and 0.5.5 moves below it', async () => {
    await withRollback(db, async tx => {
      await ensureGameVersion(tx, '0.5.5.10', {
        releasedAt: dec12,
        estimated: true,
        log: quiet,
      })
      const { log, out } = logger()
      const result = await ensureGameVersion(tx, '1.0 Patch Notes', {
        releasedAt: dec11,
        estimated: false,
        log,
      })
      const below = new Date(dec11.getTime() - 1)
      expect(result.outcome).toBe('created')
      expect(result.neighboursMoved).toEqual([
        { version: '0.5.5', from: dec12, to: below },
      ])
      expect(await stored(tx, '1.0.0')).toMatchObject({
        releasedAt: dec11,
        releasedAtEstimated: false,
      })
      expect(await stored(tx, '0.5.5')).toMatchObject({
        releasedAt: below,
        releasedAtEstimated: true,
      })
      expect(warnings(out)).toEqual([
        expect.objectContaining({
          version: '0.5.5',
          from: dec12.toISOString(),
          to: below.toISOString(),
          confirmedBy: '1.0.0',
        }),
      ])
    })
  })
})

describe('moved-date warnings', () => {
  test('a moved estimate is not logged when its transaction does not commit', async () => {
    await withRollback(db, async tx => {
      await setGameVersion(tx, '1.0.0', dec11, quiet)
      const { log, out } = logger()
      const attempt = ensureGameVersion(failingCommit(tx), '0.5.5.10', {
        releasedAt: dec12,
        estimated: true,
        log,
      })
      await expect(attempt).rejects.toThrow('commit failed')
      expect(await stored(tx, '0.5.5')).toBeUndefined()
      expect(out.lines()).toEqual([])
    })
  })

  test('moved neighbours are not logged when the transaction does not commit', async () => {
    await withRollback(db, async tx => {
      await ensureGameVersion(tx, '0.5.5.10', {
        releasedAt: dec12,
        estimated: true,
        log: quiet,
      })
      const { log, out } = logger()
      const attempt = setGameVersion(failingCommit(tx), '1.0.0', dec11, log)
      await expect(attempt).rejects.toThrow('commit failed')
      expect((await stored(tx, '0.5.5'))?.releasedAt).toEqual(dec12)
      expect(out.lines()).toEqual([])
    })
  })
})

describe('setGameVersion', () => {
  test('setGameVersion replaces a confirmed date by hand', async () => {
    await withRollback(db, async tx => {
      await setGameVersion(tx, '1.0.0', dec11, quiet)
      const later = new Date(dec11.getTime() + 3_600_000)
      const result = await setGameVersion(tx, '1.0.0', later, quiet)
      expect(result.outcome).toBe('updated')
      expect(await stored(tx, '1.0.0')).toMatchObject({
        releasedAt: later,
        releasedAtEstimated: false,
      })
    })
  })

  test('setGameVersion with the same confirmed date writes nothing', async () => {
    await withRollback(db, async tx => {
      await setGameVersion(tx, '1.0.0', dec11, quiet)
      await backdate(tx)
      const before = await stored(tx, '1.0.0')
      const result = await setGameVersion(tx, '1.0', dec11, quiet)
      expect(result.outcome).toBe('unchanged')
      expect(await stored(tx, '1.0.0')).toEqual(before)
    })
  })

  test('a confirmed date moves three estimated versions above it, keeping version order', async () => {
    await withRollback(db, async tx => {
      for (const [label, offset] of [
        ['0.5.0', day],
        ['0.5.1', 2 * day],
        ['0.5.2', 3 * day],
      ] as const) {
        await ensureGameVersion(tx, label, {
          releasedAt: at(offset),
          estimated: true,
          log: quiet,
        })
      }
      const { log, out } = logger()
      const result = await setGameVersion(tx, '0.4.0', at(5 * day), log)
      expect(result.outcome).toBe('created')
      const dates = []
      for (const version of ['0.4.0', '0.5.0', '0.5.1', '0.5.2']) {
        dates.push((await stored(tx, version))?.releasedAt)
      }
      expect(dates).toEqual([
        at(5 * day),
        at(5 * day + 1),
        at(5 * day + 2),
        at(5 * day + 3),
      ])
      expect(warnings(out).map(line => line['version'])).toEqual([
        '0.5.2',
        '0.5.1',
        '0.5.0',
      ])
    })
  })

  test.each([
    {
      side: 'below',
      estimates: [
        ['0.4.0', -3],
        ['0.4.1', -2],
        ['0.4.2', -1],
      ],
      confirm: ['0.5.0', -2],
      expected: [
        ['0.4.0', -5],
        ['0.4.1', -4],
        ['0.4.2', -3],
        ['0.5.0', -2],
      ],
    },
    {
      side: 'above',
      estimates: [
        ['0.5.0', 1],
        ['0.5.1', 2],
        ['0.5.2', 3],
      ],
      confirm: ['0.4.0', 2],
      expected: [
        ['0.4.0', 2],
        ['0.5.0', 3],
        ['0.5.1', 4],
        ['0.5.2', 5],
      ],
    },
  ] as const)(
    'a confirmed date moves estimated versions 1 ms apart $side it without two rows on one instant',
    async ({ estimates, confirm, expected }) => {
      await withRollback(db, async tx => {
        for (const [label, offset] of estimates) {
          await ensureGameVersion(tx, label, {
            releasedAt: at(offset),
            estimated: true,
            log: quiet,
          })
        }
        await setGameVersion(tx, confirm[0], at(confirm[1]), quiet)
        const dates = []
        for (const [version] of expected) {
          dates.push([version, (await stored(tx, version))?.releasedAt])
        }
        expect(dates).toEqual(
          expected.map(([version, offset]) => [version, at(offset)]),
        )
      })
    },
  )
})

describe('game_versions constraints', () => {
  test('two versions on the same released_at violate game_versions_releasedAt_unique', async () => {
    await withRollback(db, async tx => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('game_versions'))`,
      )
      await tx
        .insert(gameVersions)
        .values({ version: '97.0.0', releasedAt: dec11 })
      const cause = await tx
        .transaction(inner =>
          inner
            .insert(gameVersions)
            .values({ version: '97.0.1', releasedAt: dec11 }),
        )
        .then(
          () => undefined,
          (error: unknown) => (error as { cause?: unknown }).cause,
        )
      expect(cause).toMatchObject({
        code: '23505',
        constraint: 'game_versions_releasedAt_unique',
      })
    })
  })
})

describe('the game_versions lock', () => {
  async function holdsLock(on: Db, pid: number): Promise<boolean> {
    const result = await on.execute<{ held: boolean }>(
      sql`select exists (
        select 1 from pg_locks
        where locktype = 'advisory' and granted and objsubid = 1
          and pid = ${pid}
          and classid::bigint = (hashtext('game_versions')::bigint >> 32) & 4294967295
          and objid::bigint = hashtext('game_versions')::bigint & 4294967295
      ) as held`,
    )
    return result.rows[0]?.held === true
  }

  async function backendPid(tx: Db): Promise<number> {
    const result = await tx.execute<{ pid: number }>(
      sql`select pg_backend_pid() as pid`,
    )
    const pid = result.rows[0]?.pid
    if (pid === undefined) throw new Error('no backend pid')
    return pid
  }

  test('ensureGameVersion and setGameVersion hold the game_versions lock until their transaction ends', async () => {
    const calls: ((tx: Db) => Promise<unknown>)[] = [
      tx =>
        ensureGameVersion(tx, '0.5.5', {
          releasedAt: at(0),
          estimated: true,
          log: quiet,
        }),
      tx => setGameVersion(tx, '0.5.5', at(0), quiet),
    ]
    for (const call of calls) {
      const { pid, heldBefore, heldInside } = await withRollback(
        db,
        async tx => {
          const pid = await backendPid(tx)
          const heldBefore = await holdsLock(tx, pid)
          await call(tx)
          return { pid, heldBefore, heldInside: await holdsLock(tx, pid) }
        },
      )
      expect(heldBefore).toBe(false)
      expect(heldInside).toBe(true)
      expect(await holdsLock(other.db, pid)).toBe(false)
    }
  })
})

describe('newestGameVersion', () => {
  async function insert(tx: Db, version: string, releasedAt: string) {
    await tx
      .insert(gameVersions)
      .values({ version, releasedAt: new Date(releasedAt) })
  }

  const database = randomName('poe2_newest_version')
  let own: DbHandle | undefined

  beforeAll(async () => {
    const url = urlForDatabase(testDatabaseUrl(), database)
    await createDatabase(testDatabaseUrl(), database)
    await migrateDatabase(url)
    own = createDb(url)
  }, 120_000)

  afterAll(async () => {
    await own?.close()
    await dropDatabase(testDatabaseUrl(), database)
  }, 120_000)

  async function withNoVersions(fn: (tx: Db) => Promise<void>) {
    if (own === undefined) throw new Error('the test database is not open')
    await withRollback(own.db, fn)
  }

  test('G1: no game version row throws NoGameVersionError, a ReferenceDataError without a cause', async () => {
    await withNoVersions(async tx => {
      const error: unknown = await newestGameVersion(tx).catch(
        (thrown: unknown) => thrown,
      )
      expect(error).toBeInstanceOf(NoGameVersionError)
      expect(error).toBeInstanceOf(ReferenceDataError)
      expect((error as Error).cause).toBeUndefined()
      expect((error as Error).message).toContain('pnpm game-version:set')
    })
  })

  test('G2: the newest of three rows by released_at, not by insert order', async () => {
    await withNoVersions(async tx => {
      await insert(tx, '0.5.5', '2026-09-02T00:00:00Z')
      await insert(tx, '0.5.3', '2026-06-01T00:00:00Z')
      await insert(tx, '0.5.6', '2026-11-01T00:00:00Z')
      expect((await newestGameVersion(tx)).version).toBe('0.5.6')
    })
  })

  test('G3: a single row is the newest', async () => {
    await withNoVersions(async tx => {
      await insert(tx, '0.5.5', '2026-09-02T00:00:00Z')
      expect((await newestGameVersion(tx)).version).toBe('0.5.5')
    })
  })
})
