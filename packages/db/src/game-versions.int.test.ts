import { createLogger, type Logger } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import { eq, sql } from 'drizzle-orm'
import { afterAll, describe, expect, test } from 'vitest'
import type { Db } from './client.ts'
import { ensureGameVersion, setGameVersion } from './game-versions.ts'
import { ReferenceDataError } from './reference-error.ts'
import { gameVersions } from './schema/index.ts'
import { testConfig } from './test-databases.ts'
import { createTestDb, withRollback } from './testing.ts'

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

describe('setGameVersion', () => {
  test('setGameVersion replaces a confirmed date by hand, keeping version order', async () => {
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
})

describe('the game_versions lock', () => {
  async function tryLock(): Promise<boolean | undefined> {
    const result = await other.db.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtext('game_versions')) as locked`,
    )
    return result.rows[0]?.locked
  }

  async function freeSoon(): Promise<boolean | undefined> {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await tryLock()) return true
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return tryLock()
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
      const heldInside = await withRollback(db, async tx => {
        await call(tx)
        return tryLock()
      })
      expect(heldInside).toBe(false)
      expect(await freeSoon()).toBe(true)
    }
  })
})
