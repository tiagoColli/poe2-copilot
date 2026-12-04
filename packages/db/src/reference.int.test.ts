import { asc, eq, inArray, sql } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { afterAll, describe, expect, test } from 'vitest'
import type { Db } from './client.ts'
import {
  importLockKey,
  importVersion,
  latestForVersion,
  upsertGameVersion,
  upsertLeague,
  type ImportRow,
} from './reference.ts'
import { gameVersions, leagues, refMods } from './schema/index.ts'
import {
  versionedRefTable,
  type VersionedRefTable,
} from './schema/versioned-ref-table.ts'
import { randomName, testConfig } from './test-databases.ts'
import { createTableSql, referenceError } from './test-fixture.ts'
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
  for (const version of creationOrder) {
    const row = await upsertGameVersion(tx, {
      version,
      releasedAt: releases[version],
    })
    ids[version] = row.id
  }
  return ids
}

async function backdate(tx: Db, table: PgTable): Promise<void> {
  await tx.execute(
    sql`update ${table} set updated_at = ${longAgo.toISOString()}`,
  )
}

async function createTable(tx: Db, table: VersionedRefTable): Promise<void> {
  for (const statement of await createTableSql(table)) {
    await tx.execute(sql.raw(statement))
  }
}

function mods(...ids: string[]): ModRow[] {
  return ids.map(modId => ({ modId, data: { id: modId, tier: 1 } }))
}

async function storedMods(tx: Db, versionId: string) {
  return tx
    .select()
    .from(refMods)
    .where(eq(refMods.gameVersionId, versionId))
    .orderBy(asc(refMods.modId))
}

async function snapshot(tx: Db, versionId: string) {
  return (await storedMods(tx, versionId)).map(({ modId, data }) => ({
    modId,
    data,
  }))
}

describe('upsertGameVersion and upsertLeague', () => {
  test('upsertGameVersion stores a version and sending it again changes nothing', async () => {
    await withRollback(db, async tx => {
      const input = { version: '1.0.0', releasedAt: releases['1.0.0'] }
      const first = await upsertGameVersion(tx, input)
      expect(first.releasedAt).toEqual(releases['1.0.0'])
      await backdate(tx, gameVersions)
      const second = await upsertGameVersion(tx, input)
      expect(second).toEqual({ ...first, updatedAt: longAgo })
      expect(
        await tx
          .select()
          .from(gameVersions)
          .where(eq(gameVersions.version, '1.0.0')),
      ).toEqual([second])
    })
  })

  test('upsertGameVersion with a changed releasedAt updates the stored version', async () => {
    await withRollback(db, async tx => {
      const first = await upsertGameVersion(tx, {
        version: '1.0.0',
        releasedAt: releases['1.0.0'],
      })
      await backdate(tx, gameVersions)
      const moved = new Date('2026-12-12T18:30:00Z')
      const second = await upsertGameVersion(tx, {
        version: '1.0.0',
        releasedAt: moved,
      })
      expect(second).toMatchObject({ id: first.id, releasedAt: moved })
      expect(second.updatedAt).not.toEqual(longAgo)
    })
  })

  test('upsertGameVersion with another version’s released_at fails on the unique constraint', async () => {
    await withRollback(db, async tx => {
      await upsertGameVersion(tx, {
        version: 'a',
        releasedAt: releases['1.0.0'],
      })
      await expect(
        tx.transaction(inner =>
          upsertGameVersion(inner, {
            version: 'b',
            releasedAt: releases['1.0.0'],
          }),
        ),
      ).rejects.toMatchObject({
        cause: { code: '23505', constraint: 'game_versions_releasedAt_unique' },
      })
    })
  })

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

describe('importVersion', () => {
  test('importVersion writes ref_mods rows in the migrated test database', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      expect(await importVersion(tx, refMods, '1.0.0', mods('a', 'b'))).toEqual(
        {
          upserted: 2,
          deleted: 0,
        },
      )
      expect(await snapshot(tx, ids['1.0.0'])).toEqual(mods('a', 'b'))
    })
  })

  test('importVersion writes only the key columns and data of each row', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      const forcedId = '0190c8d4-0000-7000-8000-000000000000'
      const row = {
        modId: 'a',
        data: { x: 1 },
        id: forcedId,
        gameVersionId: ids['0.4.0'],
        createdAt: longAgo,
        updatedAt: longAgo,
      }
      await importVersion(tx, refMods, '1.0.0', [row as ModRow])
      const [stored] = await storedMods(tx, ids['1.0.0'])
      expect(stored).toMatchObject({ modId: 'a', data: { x: 1 } })
      expect(stored?.id).not.toBe(forcedId)
      expect(stored?.createdAt).not.toEqual(longAgo)
      expect(stored?.updatedAt).not.toEqual(longAgo)
    })
  })

  test('importing the same version twice changes nothing', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      await importVersion(tx, refMods, '1.0.0', mods('a', 'b', 'c'))
      await backdate(tx, refMods)
      const before = await storedMods(tx, ids['1.0.0'])
      expect(
        await importVersion(tx, refMods, '1.0.0', mods('a', 'b', 'c')),
      ).toEqual({
        upserted: 0,
        deleted: 0,
      })
      expect(await storedMods(tx, ids['1.0.0'])).toEqual(before)
    })
  })

  test('data with a different key order or 1.0 instead of 1 is not rewritten', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      await importVersion(tx, refMods, '1.0.0', [
        { modId: 'a', data: { x: 1, y: 2 } },
      ])
      await tx
        .update(refMods)
        .set({ data: sql`'{"x": 1.0, "y": 2}'::jsonb` })
        .where(eq(refMods.gameVersionId, ids['1.0.0']))
      await backdate(tx, refMods)
      const before = await storedMods(tx, ids['1.0.0'])
      const stored = await tx.execute<{ text: string }>(
        sql`select ${refMods.data}::text as text from ${refMods} where ${refMods.gameVersionId} = ${ids['1.0.0']}`,
      )
      expect(stored.rows).toEqual([{ text: '{"x": 1.0, "y": 2}' }])
      expect(
        await importVersion(tx, refMods, '1.0.0', [
          { modId: 'a', data: { y: 2, x: 1 } },
        ]),
      ).toEqual({ upserted: 0, deleted: 0 })
      expect(await storedMods(tx, ids['1.0.0'])).toEqual(before)
    })
  })

  test('keys may hold any text: commas, quotes, braces, backslashes, NULL, empty, unicode', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      const keys = [',', '"', '{}', '\\', 'NULL', '', 'a b', 'ünïcødé 日本']
      expect(await importVersion(tx, refMods, '1.0.0', mods(...keys))).toEqual({
        upserted: keys.length,
        deleted: 0,
      })
      expect(await importVersion(tx, refMods, '1.0.0', mods(...keys))).toEqual({
        upserted: 0,
        deleted: 0,
      })
      const kept = keys.filter(key => key !== 'NULL' && key !== '')
      expect(await importVersion(tx, refMods, '1.0.0', mods(...kept))).toEqual({
        upserted: 0,
        deleted: 2,
      })
      expect(
        (await snapshot(tx, ids['1.0.0'])).map(row => row.modId).sort(),
      ).toEqual([...kept].sort())
    })
  })

  test('imports 22,000 rows, more than one statement can bind, and re-imports them as a no-op', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      const rows = mods(
        ...Array.from({ length: 22_000 }, (_, i) => 'mod' + String(i)),
      )
      expect(await importVersion(tx, refMods, '1.0.0', rows)).toEqual({
        upserted: 22_000,
        deleted: 0,
      })
      expect(await importVersion(tx, refMods, '1.0.0', rows)).toEqual({
        upserted: 0,
        deleted: 0,
      })
      expect(await storedMods(tx, ids['1.0.0'])).toHaveLength(22_000)
    })
  }, 60_000)

  test('a failed chunk rolls the whole import back and throws a short error with the database error as cause', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      await importVersion(tx, refMods, '1.0.0', mods('a', 'b'))
      const before = await storedMods(tx, ids['1.0.0'])
      const rows: ModRow[] = [
        ...mods(...Array.from({ length: 1000 }, (_, i) => 'new' + String(i))),
        { modId: 'bad', data: { text: '\u0000' } },
      ]
      const error = await referenceError(
        importVersion(tx, refMods, '1.0.0', rows),
      )
      expect(error.message).toBe(
        'import into ref_mods for 1.0.0 failed at chunk 2 of 2: unsupported Unicode escape sequence',
      )
      expect(error.cause).toMatchObject({ code: '22P05' })
      expect(await storedMods(tx, ids['1.0.0'])).toEqual(before)
    })
  })

  test('re-importing a changed input updates, inserts and deletes so the snapshot equals the input', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      await importVersion(tx, refMods, '1.0.0', mods('a', 'b', 'c'))
      await backdate(tx, refMods)
      const [a, b, c] = await storedMods(tx, ids['1.0.0'])
      const input: ModRow[] = [
        { modId: 'a', data: { id: 'a', tier: 2 } },
        { modId: 'b', data: { id: 'b', tier: 1 } },
        { modId: 'd', data: { id: 'd', tier: 1 } },
      ]
      expect(await importVersion(tx, refMods, '1.0.0', input)).toEqual({
        upserted: 2,
        deleted: 1,
      })
      const after = await storedMods(tx, ids['1.0.0'])
      expect(after.map(({ modId, data }) => ({ modId, data }))).toEqual(input)
      expect(after[0]?.id).toBe(a?.id)
      expect(after[0]?.updatedAt).not.toEqual(longAgo)
      expect(after[1]).toEqual(b)
      expect(after.some(row => row.id === c?.id)).toBe(false)
    })
  })

  test('two-key table: a re-import deletes only the missing (a, b) pairs', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      const pairs = versionedRefTable(randomName('ref_two'), ['a', 'b'])
      await createTable(tx, pairs)
      const row = (a: string, b: string) => ({ a, b, data: { a, b } })
      await importVersion(tx, pairs, '1.0.0', [
        row('1', 'x'),
        row('1', 'y'),
        row('2', 'x'),
        row('2', 'y'),
      ])
      expect(
        await importVersion(tx, pairs, '1.0.0', [row('1', 'x'), row('2', 'y')]),
      ).toEqual({ upserted: 0, deleted: 2 })
      const stored = await tx
        .select({ a: pairs.a, b: pairs.b })
        .from(pairs)
        .where(eq(pairs.gameVersionId, ids['1.0.0']))
        .orderBy(asc(pairs.a), asc(pairs.b))
      expect(stored).toEqual([
        { a: '1', b: 'x' },
        { a: '2', b: 'y' },
      ])
    })
  })

  test('an import of one version leaves other versions’ rows alone, even an older version after a newer one', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      await importVersion(tx, refMods, '1.0.0', mods('a', 'b'))
      const newer = await storedMods(tx, ids['1.0.0'])
      await importVersion(tx, refMods, '0.4.0', mods('b', 'c'))
      await importVersion(tx, refMods, '0.4.0', mods('c'))
      expect(await storedMods(tx, ids['1.0.0'])).toEqual(newer)
      expect(await snapshot(tx, ids['0.4.0'])).toEqual(mods('c'))
    })
  })

  test('an import holds a lock that blocks a second import of the same version, not of another version or table', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      await importVersion(tx, refMods, '1.0.0', mods('a'))
      const tryLock = async (table: VersionedRefTable, versionId: string) => {
        const result = await other.db.execute<{ locked: boolean }>(
          sql`select pg_try_advisory_xact_lock(${importLockKey(table, versionId)}) as locked`,
        )
        return result.rows[0]?.locked
      }
      const otherTable = versionedRefTable('ref_other', ['modId'])
      expect(await tryLock(refMods, ids['1.0.0'])).toBe(false)
      expect(await tryLock(refMods, ids['0.4.0'])).toBe(true)
      expect(await tryLock(otherTable, ids['1.0.0'])).toBe(true)
    })
  })

  test('allowEmpty: true deletes the whole snapshot', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      await importVersion(tx, refMods, '1.0.0', mods('a', 'b'))
      await importVersion(tx, refMods, '0.4.0', mods('a'))
      expect(
        await importVersion(tx, refMods, '1.0.0', [], { allowEmpty: true }),
      ).toEqual({ upserted: 0, deleted: 2 })
      expect(await storedMods(tx, ids['1.0.0'])).toEqual([])
      expect(await storedMods(tx, ids['0.4.0'])).toHaveLength(1)
    })
  })

  test('importVersion on an unknown version throws and creates no version', async () => {
    await withRollback(db, async tx => {
      const before = await tx.select().from(refMods)
      const error = await referenceError(
        importVersion(tx, refMods, '9.9.9', mods('a')),
      )
      expect(error.message).toBe('unknown game version "9.9.9"')
      expect(
        await tx
          .select()
          .from(gameVersions)
          .where(eq(gameVersions.version, '9.9.9')),
      ).toEqual([])
      expect(await tx.select().from(refMods)).toEqual(before)
    })
  })
})

describe('latestForVersion', () => {
  async function scenario(tx: Db) {
    const ids = await createVersions(tx)
    const pairs = versionedRefTable(randomName('ref_two'), ['a', 'b'])
    await createTable(tx, pairs)
    await importVersion(tx, refMods, '0.4.0', mods('c', 'a', 'b'))
    await importVersion(tx, refMods, '1.0.0', mods('x', 'y'))
    await importVersion(tx, pairs, '0.5.0', [{ a: '1', b: '2', data: {} }])
    return ids
  }

  const keysOf = (rows: { modId: string }[]) => rows.map(row => row.modId)

  test('latestForVersion returns X’s own snapshot', async () => {
    await withRollback(db, async tx => {
      const ids = await scenario(tx)
      const rows = await latestForVersion(tx, refMods, '1.0.0')
      expect(keysOf(rows)).toEqual(['x', 'y'])
      expect(rows.every(row => row.gameVersionId === ids['1.0.0'])).toBe(true)
    })
  })

  test('latestForVersion falls back to the newest older version that has rows', async () => {
    await withRollback(db, async tx => {
      const ids = await scenario(tx)
      const rows = await latestForVersion(tx, refMods, '0.5.0')
      expect(keysOf(rows)).toEqual(['a', 'b', 'c'])
      expect(rows.every(row => row.gameVersionId === ids['0.4.0'])).toBe(true)
    })
  })

  test('latestForVersion picks the newer of two older snapshots by released_at, not by creation order', async () => {
    await withRollback(db, async tx => {
      const ids = await createVersions(tx)
      await importVersion(tx, refMods, '0.4.0', mods('four'))
      await importVersion(tx, refMods, '0.3.0', mods('three'))
      const rows = await latestForVersion(tx, refMods, '0.5.0')
      expect(keysOf(rows)).toEqual(['four'])
      expect(rows[0]?.gameVersionId).toBe(ids['0.4.0'])
    })
  })

  test('latestForVersion ignores newer versions and versions without rows in this table', async () => {
    await withRollback(db, async tx => {
      await scenario(tx)
      expect(keysOf(await latestForVersion(tx, refMods, '0.4.0'))).toEqual([
        'a',
        'b',
        'c',
      ])
      expect(keysOf(await latestForVersion(tx, refMods, '0.5.0'))).toEqual([
        'a',
        'b',
        'c',
      ])
    })
  })

  test('latestForVersion finds X’s own snapshot when released_at has microseconds', async () => {
    await withRollback(db, async tx => {
      await scenario(tx)
      await tx.execute(
        sql`update ${gameVersions} set released_at = released_at + interval '123 microseconds' where version = '1.0.0'`,
      )
      expect(keysOf(await latestForVersion(tx, refMods, '1.0.0'))).toEqual([
        'x',
        'y',
      ])
    })
  })

  test('latestForVersion falls back to the older snapshot after allowEmpty emptied X', async () => {
    await withRollback(db, async tx => {
      await scenario(tx)
      await importVersion(tx, refMods, '1.0.0', [], { allowEmpty: true })
      expect(keysOf(await latestForVersion(tx, refMods, '1.0.0'))).toEqual([
        'a',
        'b',
        'c',
      ])
    })
  })

  test('latestForVersion returns [] when X is older than every imported version', async () => {
    await withRollback(db, async tx => {
      await scenario(tx)
      expect(await latestForVersion(tx, refMods, '0.3.0')).toEqual([])
    })
  })

  test('latestForVersion throws on an unknown version name', async () => {
    await withRollback(db, async tx => {
      await scenario(tx)
      const error = await referenceError(latestForVersion(tx, refMods, 'nope'))
      expect(error.message).toBe('unknown game version "nope"')
    })
  })

  test('latestForVersion returns rows ordered by key', async () => {
    await withRollback(db, async tx => {
      await scenario(tx)
      const rows = await latestForVersion(tx, refMods, '0.4.0')
      expect(rows.map(({ modId, data }) => ({ modId, data }))).toEqual(
        mods('a', 'b', 'c'),
      )
    })
  })
})
