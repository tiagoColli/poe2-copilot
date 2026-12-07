import { asc, eq, inArray, sql } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { afterAll, describe, expect, test } from 'vitest'
import type { Db } from './client.ts'
import {
  importCurrent,
  importLockKey,
  upsertLeague,
  type ImportRow,
} from './reference.ts'
import { gameVersions, leagues, refMods, refUniques } from './schema/index.ts'
import type { RefTable } from './schema/ref-table.ts'
import { testConfig } from './test-databases.ts'
import { referenceError } from './test-fixture.ts'
import { createTestDb, withRollback } from './testing.ts'

const handle = createTestDb(testConfig())
const other = createTestDb(testConfig())
const { db } = handle

afterAll(async () => {
  await handle.close()
  await other.close()
})

type ModRow = ImportRow<typeof refMods>

const releases = {
  '0.3.0': new Date('2026-06-01T10:00:00Z'),
  '0.4.0': new Date('2026-08-01T10:00:00Z'),
  '0.5.0': new Date('2026-10-01T10:00:00Z'),
  '1.0.0': new Date('2026-12-11T18:30:00Z'),
}

type Version = keyof typeof releases

const creationOrder: Version[] = ['1.0.0', '0.4.0', '0.5.0', '0.3.0']

const longAgo = new Date('2000-01-01T00:00:00Z')

async function createVersions(tx: Db): Promise<Record<Version, string>> {
  const ids = {} as Record<Version, string>
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('game_versions'))`)
  for (const version of creationOrder) {
    const [row] = await tx
      .insert(gameVersions)
      .values({
        version,
        releasedAt: releases[version],
        releasedAtEstimated: false,
      })
      .returning()
    if (row === undefined) throw new Error(`no version ${version}`)
    ids[version] = row.id
  }
  return ids
}

async function backdate(tx: Db, table: PgTable): Promise<void> {
  await tx.execute(
    sql`update ${table} set updated_at = ${longAgo.toISOString()}`,
  )
}

function mods(...ids: string[]): ModRow[] {
  return ids.map(modId => ({ modId, data: { id: modId, tier: 1 } }))
}

async function emptyMods(tx: Db): Promise<void> {
  await tx.delete(refMods)
}

async function storedMods(tx: Db) {
  return tx.select().from(refMods).orderBy(asc(refMods.modId))
}

async function snapshot(tx: Db) {
  return (await storedMods(tx)).map(({ modId, data }) => ({ modId, data }))
}

describe('upsertLeague', () => {
  test('upsertLeague inserts a league, then updates active and endsAt for the same name and realm', async () => {
    await withRollback(db, async tx => {
      const inserted = await upsertLeague(tx, {
        name: 'Standard',
        realm: 'pc',
        active: true,
      })
      expect(inserted).toMatchObject({
        startsAt: null,
        endsAt: null,
        gameVersionId: null,
        active: true,
      })
      await backdate(tx, leagues)
      const again = await upsertLeague(tx, {
        name: 'Standard',
        realm: 'pc',
        active: true,
      })
      expect(again).toEqual({ ...inserted, updatedAt: longAgo })

      const endsAt = new Date('2026-12-10T00:00:00Z')
      const updated = await upsertLeague(tx, {
        name: 'Standard',
        realm: 'pc',
        active: false,
        endsAt,
      })
      expect(updated).toMatchObject({ id: inserted.id, active: false, endsAt })
      expect(updated.updatedAt).not.toEqual(longAgo)

      await upsertLeague(tx, { name: 'Standard', realm: 'xbox', active: true })
      expect(
        await tx.select().from(leagues).where(eq(leagues.name, 'Standard')),
      ).toHaveLength(2)
    })
  })

  test('upsertLeague links a game version by name and throws on an unknown one without writing', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      const league = await upsertLeague(tx, {
        name: 'Dawn',
        realm: 'pc',
        active: true,
        gameVersion: '0.4.0',
      })
      expect(league.gameVersionId).toBe(ids['0.4.0'])

      const error = await referenceError(
        upsertLeague(tx, {
          name: 'Other',
          realm: 'pc',
          active: true,
          gameVersion: 'nope',
        }),
      )
      expect(error.message).toBe('unknown game version "nope"')
      expect(
        await tx
          .select()
          .from(leagues)
          .where(inArray(leagues.name, ['Dawn', 'Other'])),
      ).toEqual([league])
    })
  })

  test('upsertLeague without gameVersion keeps the stored one; null clears it', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      const startsAt = new Date('2026-08-01T20:00:00Z')
      const base = { name: 'Dawn', realm: 'pc', active: true }
      await upsertLeague(tx, { ...base, startsAt, gameVersion: '0.4.0' })

      const kept = await upsertLeague(tx, base)
      expect(kept).toMatchObject({ startsAt, gameVersionId: ids['0.4.0'] })

      const cleared = await upsertLeague(tx, { ...base, gameVersion: null })
      expect(cleared).toMatchObject({ startsAt, gameVersionId: null })
    })
  })

  test('upsertLeague with the same gameVersion changes nothing; startsAt and endsAt null clear them', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      const base = {
        name: 'Dawn',
        realm: 'pc',
        active: true,
        gameVersion: '0.4.0',
      }
      const dates = {
        startsAt: new Date('2026-08-01T20:00:00Z'),
        endsAt: new Date('2026-11-30T20:00:00Z'),
      }
      const first = await upsertLeague(tx, { ...base, ...dates })
      await backdate(tx, leagues)
      const same = await upsertLeague(tx, { ...base, ...dates })
      expect(same).toEqual({ ...first, updatedAt: longAgo })

      const cleared = await upsertLeague(tx, {
        ...base,
        startsAt: null,
        endsAt: null,
      })
      expect(cleared).toMatchObject({
        id: first.id,
        startsAt: null,
        endsAt: null,
        gameVersionId: ids['0.4.0'],
      })
      expect(cleared.updatedAt).not.toEqual(longAgo)
    })
  })
})

describe('importCurrent', () => {
  test('importCurrent writes 3 rows into an empty table', async () => {
    await withRollback(db, async tx => {
      await emptyMods(tx)
      expect(await importCurrent(tx, refMods, mods('a', 'b', 'c'))).toEqual({
        upserted: 3,
        deleted: 0,
      })
      expect(await snapshot(tx)).toEqual(mods('a', 'b', 'c'))
    })
  })

  test('importing the same rows again writes nothing and keeps updated_at', async () => {
    await withRollback(db, async tx => {
      await emptyMods(tx)
      await importCurrent(tx, refMods, mods('a', 'b', 'c'))
      await backdate(tx, refMods)
      const before = await storedMods(tx)
      expect(await importCurrent(tx, refMods, mods('a', 'b', 'c'))).toEqual({
        upserted: 0,
        deleted: 0,
      })
      expect(await storedMods(tx)).toEqual(before)
    })
  })

  test('importCurrent replaces the table: changed rows update, missing keys go', async () => {
    await withRollback(db, async tx => {
      await emptyMods(tx)
      await importCurrent(tx, refMods, mods('a', 'b', 'c'))
      await backdate(tx, refMods)
      const [a, b, c] = await storedMods(tx)
      const changed: ModRow[] = [
        { modId: 'a', data: { id: 'a', tier: 2 } },
        { modId: 'b', data: { id: 'b', tier: 1 } },
        { modId: 'c', data: { id: 'c', tier: 1 } },
      ]
      expect(await importCurrent(tx, refMods, changed)).toEqual({
        upserted: 1,
        deleted: 0,
      })
      expect(await importCurrent(tx, refMods, changed.slice(0, 2))).toEqual({
        upserted: 0,
        deleted: 1,
      })
      const after = await storedMods(tx)
      expect(after.map(({ modId, data }) => ({ modId, data }))).toEqual(
        changed.slice(0, 2),
      )
      expect(after[0]?.id).toBe(a?.id)
      expect(after[0]?.updatedAt).not.toEqual(longAgo)
      expect(after[1]).toEqual(b)
      expect(after.some(row => row.id === c?.id)).toBe(false)
    })
  })

  test('importCurrent writes only the key columns and data of each row', async () => {
    await withRollback(db, async tx => {
      await emptyMods(tx)
      const forcedId = '0190c8d4-0000-7000-8000-000000000000'
      const row = {
        modId: 'a',
        data: { x: 1 },
        id: forcedId,
        createdAt: longAgo,
        updatedAt: longAgo,
      }
      await importCurrent(tx, refMods, [row as ModRow])
      const [stored] = await storedMods(tx)
      expect(stored).toMatchObject({ modId: 'a', data: { x: 1 } })
      expect(stored?.id).not.toBe(forcedId)
      expect(stored?.createdAt).not.toEqual(longAgo)
      expect(stored?.updatedAt).not.toEqual(longAgo)
    })
  })

  test('data with a different key order or 1.0 instead of 1 is not rewritten', async () => {
    await withRollback(db, async tx => {
      await emptyMods(tx)
      await importCurrent(tx, refMods, [{ modId: 'a', data: { x: 1, y: 2 } }])
      await tx.update(refMods).set({ data: sql`'{"x": 1.0, "y": 2}'::jsonb` })
      await backdate(tx, refMods)
      const before = await storedMods(tx)
      expect(
        await importCurrent(tx, refMods, [
          { modId: 'a', data: { y: 2, x: 1 } },
        ]),
      ).toEqual({ upserted: 0, deleted: 0 })
      expect(await storedMods(tx)).toEqual(before)
    })
  })

  test('a string as data is stored and re-imported as a no-op', async () => {
    await withRollback(db, async tx => {
      await emptyMods(tx)
      const rows = [
        { modId: 'flavour', data: 'Danger is the price of wealth.' },
      ]
      expect(await importCurrent(tx, refMods, rows)).toEqual({
        upserted: 1,
        deleted: 0,
      })
      expect(await importCurrent(tx, refMods, rows)).toEqual({
        upserted: 0,
        deleted: 0,
      })
      expect(await snapshot(tx)).toEqual(rows)
    })
  })

  test('keys may hold any text: commas, quotes, braces, backslashes, NULL, empty, unicode', async () => {
    await withRollback(db, async tx => {
      await emptyMods(tx)
      const keys = [',', '"', '{}', '\\', 'NULL', '', 'a b', 'ünïcødé 日本']
      expect(await importCurrent(tx, refMods, mods(...keys))).toEqual({
        upserted: keys.length,
        deleted: 0,
      })
      const kept = keys.filter(key => key !== 'NULL' && key !== '')
      expect(await importCurrent(tx, refMods, mods(...kept))).toEqual({
        upserted: 0,
        deleted: 2,
      })
      expect((await snapshot(tx)).map(row => row.modId).sort()).toEqual(
        [...kept].sort(),
      )
    })
  })

  test('imports 2,500 rows in 3 chunks, then grows to 26,185 rows, the size of stats_by_file', async () => {
    await withRollback(db, async tx => {
      await emptyMods(tx)
      const names = (count: number) =>
        Array.from({ length: count }, (_, i) => 'mod' + String(i))
      expect(await importCurrent(tx, refMods, mods(...names(2500)))).toEqual({
        upserted: 2500,
        deleted: 0,
      })
      expect(await importCurrent(tx, refMods, mods(...names(26_185)))).toEqual({
        upserted: 26_185 - 2500,
        deleted: 0,
      })
      expect(await storedMods(tx)).toHaveLength(26_185)
    })
  }, 60_000)

  test('two key columns: a missing pair is deleted, a pair sharing one part is kept', async () => {
    await withRollback(db, async tx => {
      await tx.delete(refUniques)
      const row = (name: string, visualId: string) => ({
        name,
        visualId,
        data: { name, visualId },
      })
      await importCurrent(tx, refUniques, [
        row('Grip of Kulemak', 'a'),
        row('Grip of Kulemak', 'b'),
        row('Astramentis', 'a'),
      ])
      expect(
        await importCurrent(tx, refUniques, [
          row('Grip of Kulemak', 'a'),
          row('Astramentis', 'a'),
        ]),
      ).toEqual({ upserted: 0, deleted: 1 })
      expect(
        await tx
          .select({ name: refUniques.name, visualId: refUniques.visualId })
          .from(refUniques)
          .orderBy(asc(refUniques.name), asc(refUniques.visualId)),
      ).toEqual([
        { name: 'Astramentis', visualId: 'a' },
        { name: 'Grip of Kulemak', visualId: 'a' },
      ])
    })
  })

  test('a failed chunk rolls the whole import back and throws an error naming the chunk, with the database error as cause', async () => {
    await withRollback(db, async tx => {
      await emptyMods(tx)
      await importCurrent(tx, refMods, mods('a', 'b'))
      const before = await storedMods(tx)
      const rows: ModRow[] = [
        ...mods(...Array.from({ length: 1000 }, (_, i) => 'new' + String(i))),
        { modId: 'bad', data: { text: '\u0000' } },
      ]
      const error = await referenceError(importCurrent(tx, refMods, rows))
      expect(error.message).toBe(
        'import into ref_mods failed at chunk 2 of 2: unsupported Unicode escape sequence',
      )
      expect(error.cause).toMatchObject({ code: '22P05' })
      expect(await storedMods(tx)).toEqual(before)
    })
  })

  test('allowEmpty: true empties the table', async () => {
    await withRollback(db, async tx => {
      await emptyMods(tx)
      await importCurrent(tx, refMods, mods('a', 'b'))
      expect(
        await importCurrent(tx, refMods, [], { allowEmpty: true }),
      ).toEqual({ upserted: 0, deleted: 2 })
      expect(await storedMods(tx)).toEqual([])
    })
  })

  test('an import holds a lock on its table until it commits, not on another table', async () => {
    // Other test files import into the same tables in parallel, so look only
    // at the locks held by this transaction's backend.
    const holdsLock = async (pid: number, table: RefTable) => {
      const result = await other.db.execute<{ held: boolean }>(
        sql`select exists (
          select 1 from pg_locks
          where locktype = 'advisory' and granted and pid = ${pid}
            and ((classid::bigint << 32) | objid::bigint) = ${importLockKey(table)}
        ) as held`,
      )
      return result.rows[0]?.held
    }
    let pid = 0
    await withRollback(db, async tx => {
      const result = await tx.execute<{ pid: number }>(
        sql`select pg_backend_pid() as pid`,
      )
      pid = result.rows[0]?.pid ?? 0
      await emptyMods(tx)
      await importCurrent(tx, refMods, mods('a'))
      expect(await holdsLock(pid, refMods)).toBe(true)
      expect(await holdsLock(pid, refUniques)).toBe(false)
    })
    expect(await holdsLock(pid, refMods)).toBe(false)
  })
})
