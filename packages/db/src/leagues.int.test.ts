import { and, eq, sql } from 'drizzle-orm'
import { afterAll, describe, expect, test, vi } from 'vitest'
import type { Db } from './client.ts'
import {
  findLeagueState,
  leagueDayOf,
  linkGameVersions,
  setLeagueStart,
  syncLeagues,
  type ListedLeagueInput,
} from './leagues.ts'
import { ReferenceDataError } from './reference-error.ts'
import { gameVersions, leagues } from './schema/index.ts'
import { testConfig } from './test-databases.ts'
import { createTestDb, withLeaguesRollback } from './testing.ts'

vi.setConfig({ testTimeout: 30_000 })

const handle = createTestDb(testConfig())
const { db } = handle

afterAll(async () => {
  await handle.close()
})

const V050 = new Date('2026-05-21T23:30:00Z')
const V055 = new Date('2026-09-02T22:36:00Z')
const RITES = new Date('2026-09-04T20:00:00Z')
const ALDUR = new Date('2026-05-29T00:00:00Z')
const EARLY = new Date('2026-01-01T00:00:00Z')
const seenAt = new Date('2026-12-07T21:05:00Z')
const later = new Date('2026-12-08T21:05:00Z')

const fixtureNames = [
  'Forbidden Rites',
  'HC Forbidden Rites',
  'Runes of Aldur',
  'HC Runes of Aldur',
  'Standard',
  'Hardcore',
]

async function addVersions(tx: Db): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('game_versions'))`)
  await tx.insert(gameVersions).values([
    { version: '0.5.0', releasedAt: V050, releasedAtEstimated: false },
    { version: '0.5.5', releasedAt: V055, releasedAtEstimated: false },
  ])
}

function hardcore(name: string): boolean {
  return name === 'Hardcore' || name.startsWith('HC ')
}

function ninja(names: string[], at: Date = seenAt): ListedLeagueInput[] {
  return names.map(name => ({
    name,
    hardcore: hardcore(name),
    fromNinja: true,
    seenAt: at,
  }))
}

function onlyTrade2(name: string): ListedLeagueInput {
  return { name, hardcore: false, fromNinja: false, seenAt }
}

async function rowOf(tx: Db, name: string, realm = 'poe2') {
  const [row] = await tx
    .select()
    .from(leagues)
    .where(and(eq(leagues.name, name), eq(leagues.realm, realm)))
  return row
}

async function versionOf(tx: Db, name: string): Promise<string | null> {
  const row = await rowOf(tx, name)
  if (row?.gameVersionId == null) return null
  const [version] = await tx
    .select()
    .from(gameVersions)
    .where(eq(gameVersions.id, row.gameVersionId))
  return version?.version ?? null
}

async function insertLeague(
  tx: Db,
  values: Partial<typeof leagues.$inferInsert> & { name: string },
): Promise<void> {
  await tx.insert(leagues).values({
    realm: 'poe2',
    active: true,
    hardcore: hardcore(values.name),
    ...values,
  })
}

describe('leagues columns', () => {
  test('a league inserted with only name, realm and active gets hardcore false, starts_at_estimated true and last_seen_at null', async () => {
    const row = await withLeaguesRollback(db, async tx => {
      await tx
        .insert(leagues)
        .values({ name: 'Standard', realm: 'poe2', active: true })
      return rowOf(tx, 'Standard')
    })
    expect(row).toMatchObject({
      hardcore: false,
      startsAtEstimated: true,
      lastSeenAt: null,
    })
  })
})

describe('syncLeagues', () => {
  test('first sync inserts every listed league as active poe2 rows with hardcore from the name', async () => {
    const { result, rows } = await withLeaguesRollback(db, async tx => {
      const result = await syncLeagues(tx, {
        listed: ninja(fixtureNames),
        firstRun: true,
      })
      return { result, rows: await tx.select().from(leagues) }
    })
    expect(result.inserted).toHaveLength(6)
    expect(result.estimated).toEqual([])
    expect(result.written).toBe(6)
    expect(rows).toHaveLength(6)
    for (const row of rows) {
      expect(row).toMatchObject({
        realm: 'poe2',
        active: true,
        startsAt: null,
        hardcore: hardcore(row.name),
        lastSeenAt: seenAt,
      })
    }
    expect(
      rows
        .filter(row => row.hardcore)
        .map(row => row.name)
        .sort(),
    ).toEqual(['HC Forbidden Rites', 'HC Runes of Aldur', 'Hardcore'])
  })

  test('a league new on a later run gets its sighting time as an estimated start', async () => {
    const { result, row } = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Standard' })
      const result = await syncLeagues(tx, {
        listed: ninja(['Standard', 'Fate of the Vaal']),
        firstRun: false,
      })
      return { result, row: await rowOf(tx, 'Fate of the Vaal') }
    })
    expect(row).toMatchObject({ startsAt: seenAt, startsAtEstimated: true })
    expect(result.estimated).toEqual(['Fate of the Vaal'])
    expect(result.inserted).toEqual([
      { name: 'Fate of the Vaal', startsAt: seenAt },
    ])
  })

  test('a hand-set start survives a sync that lists the league', async () => {
    const row = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, {
        name: 'Forbidden Rites',
        startsAt: RITES,
        startsAtEstimated: false,
      })
      await syncLeagues(tx, {
        listed: ninja(['Forbidden Rites']),
        firstRun: false,
      })
      return rowOf(tx, 'Forbidden Rites')
    })
    expect(row).toMatchObject({
      startsAt: RITES,
      startsAtEstimated: false,
      lastSeenAt: seenAt,
    })
  })

  test('an estimated start keeps the first sighting', async () => {
    const { row, first } = await withLeaguesRollback(db, async tx => {
      await syncLeagues(tx, { listed: ninja(['Standard']), firstRun: true })
      await syncLeagues(tx, {
        listed: ninja(['Standard', 'New']),
        firstRun: false,
      })
      await syncLeagues(tx, {
        listed: ninja(['Standard', 'New'], later),
        firstRun: false,
      })
      return { row: await rowOf(tx, 'New'), first: await rowOf(tx, 'Standard') }
    })
    expect(row).toMatchObject({
      startsAt: seenAt,
      startsAtEstimated: true,
      lastSeenAt: later,
    })
    expect(first).toMatchObject({
      startsAt: null,
      startsAtEstimated: true,
      lastSeenAt: later,
    })
  })

  test("a league missing from poe.ninja's list is marked inactive and kept", async () => {
    const { result, row } = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Old' })
      await insertLeague(tx, { name: 'Ended', active: false })
      const result = await syncLeagues(tx, {
        listed: ninja(['Standard']),
        firstRun: false,
      })
      return { result, row: await rowOf(tx, 'Old') }
    })
    expect(row?.active).toBe(false)
    expect(result.deactivated).toEqual(['Old'])
  })

  test('a new league only trade2 lists is inserted inactive with an estimated start', async () => {
    const row = await withLeaguesRollback(db, async tx => {
      await syncLeagues(tx, {
        listed: [...ninja(['Standard']), onlyTrade2('Extra')],
        firstRun: false,
      })
      return rowOf(tx, 'Extra')
    })
    expect(row).toMatchObject({
      active: false,
      startsAt: seenAt,
      startsAtEstimated: true,
    })
  })

  test('a league only trade2 lists is inactive', async () => {
    const { result, row } = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Extra' })
      const result = await syncLeagues(tx, {
        listed: [...ninja(['Standard']), onlyTrade2('Extra')],
        firstRun: false,
      })
      return { result, row: await rowOf(tx, 'Extra') }
    })
    expect(row?.active).toBe(false)
    expect(result.deactivated).toEqual(['Extra'])
  })

  test("an inactive league back in poe.ninja's list is active again, start unchanged", async () => {
    const row = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Back', active: false, startsAt: RITES })
      await syncLeagues(tx, { listed: ninja(['Back']), firstRun: false })
      return rowOf(tx, 'Back')
    })
    expect(row).toMatchObject({ active: true, startsAt: RITES })
  })

  test('links the newest version released at or before the start', async () => {
    const version = await withLeaguesRollback(db, async tx => {
      await addVersions(tx)
      await insertLeague(tx, { name: 'Forbidden Rites', startsAt: RITES })
      await syncLeagues(tx, {
        listed: ninja(['Forbidden Rites']),
        firstRun: false,
      })
      return versionOf(tx, 'Forbidden Rites')
    })
    expect(version).toBe('0.5.5')
  })

  test('a start with no version before it stays unlinked and is reported', async () => {
    const { result, version } = await withLeaguesRollback(db, async tx => {
      await addVersions(tx)
      await insertLeague(tx, { name: 'Early', startsAt: EARLY })
      const result = await syncLeagues(tx, {
        listed: ninja(['Early']),
        firstRun: false,
      })
      return { result, version: await versionOf(tx, 'Early') }
    })
    expect(version).toBeNull()
    expect(result.unlinked).toEqual(['Early'])
  })

  test('a start exactly at a release links that release', async () => {
    const version = await withLeaguesRollback(db, async tx => {
      await addVersions(tx)
      await insertLeague(tx, { name: 'Exact', startsAt: V055 })
      await syncLeagues(tx, { listed: ninja(['Exact']), firstRun: false })
      return versionOf(tx, 'Exact')
    })
    expect(version).toBe('0.5.5')
  })

  test('relinks when a version date moves', async () => {
    const { before, after } = await withLeaguesRollback(db, async tx => {
      await addVersions(tx)
      await insertLeague(tx, { name: 'Forbidden Rites', startsAt: RITES })
      await syncLeagues(tx, {
        listed: ninja(['Forbidden Rites']),
        firstRun: false,
      })
      const before = await versionOf(tx, 'Forbidden Rites')
      await tx
        .update(gameVersions)
        .set({ releasedAt: new Date('2026-09-10T00:00:00Z') })
        .where(eq(gameVersions.version, '0.5.5'))
      await syncLeagues(tx, {
        listed: ninja(['Forbidden Rites']),
        firstRun: false,
      })
      return { before, after: await versionOf(tx, 'Forbidden Rites') }
    })
    expect(before).toBe('0.5.5')
    expect(after).toBe('0.5.0')
  })

  test('a league not listed any more is relinked, and unlinked when no version is left before its start', async () => {
    const { result, version } = await withLeaguesRollback(db, async tx => {
      await addVersions(tx)
      await insertLeague(tx, { name: 'Runes of Aldur', startsAt: ALDUR })
      await syncLeagues(tx, { listed: ninja(['Standard']), firstRun: false })
      const linked = await versionOf(tx, 'Runes of Aldur')
      await tx
        .update(gameVersions)
        .set({ releasedAt: new Date('2026-06-10T00:00:00Z') })
        .where(eq(gameVersions.version, '0.5.0'))
      const result = await syncLeagues(tx, {
        listed: ninja(['Standard']),
        firstRun: false,
      })
      return {
        result,
        version: { linked, after: await versionOf(tx, 'Runes of Aldur') },
      }
    })
    expect(version).toEqual({ linked: '0.5.0', after: null })
    expect(result.unlinked).toEqual(['Runes of Aldur'])
  })

  test('a league of another realm is not linked, not reported and not known', async () => {
    const { result, row } = await withLeaguesRollback(db, async tx => {
      await addVersions(tx)
      await insertLeague(tx, { name: 'Standard', realm: 'pc', startsAt: EARLY })
      const result = await syncLeagues(tx, {
        listed: ninja(['Standard']),
        firstRun: false,
      })
      await tx
        .update(leagues)
        .set({ startsAt: RITES })
        .where(and(eq(leagues.name, 'Standard'), eq(leagues.realm, 'pc')))
      await linkGameVersions(tx)
      return { result, row: await rowOf(tx, 'Standard', 'pc') }
    })
    expect(result.unlinked).toEqual([])
    expect(result.inserted).toEqual([{ name: 'Standard', startsAt: seenAt }])
    expect(row?.gameVersionId).toBeNull()
  })

  test('a league with no start is not linked and not reported', async () => {
    const { result, row } = await withLeaguesRollback(db, async tx => {
      await addVersions(tx)
      const result = await syncLeagues(tx, {
        listed: ninja(['Standard']),
        firstRun: true,
      })
      return { result, row: await rowOf(tx, 'Standard') }
    })
    expect(row?.gameVersionId).toBeNull()
    expect(result.unlinked).toEqual([])
  })

  test('a league of another realm is left alone', async () => {
    const row = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Settlers', realm: 'pc' })
      await syncLeagues(tx, { listed: ninja(['Standard']), firstRun: false })
      return rowOf(tx, 'Settlers', 'pc')
    })
    expect(row?.active).toBe(true)
  })

  test('a stored softcore flag follows the name', async () => {
    const row = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'HC Forbidden Rites', hardcore: false })
      await syncLeagues(tx, {
        listed: ninja(['HC Forbidden Rites']),
        firstRun: false,
      })
      return rowOf(tx, 'HC Forbidden Rites')
    })
    expect(row?.hardcore).toBe(true)
  })

  test.each([
    ['an empty list', []],
    ['a list with no poe.ninja entry', [onlyTrade2('Extra')]],
  ])('refuses %s and writes nothing', async (_name, listed) => {
    const { error, rows } = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Old' })
      const error = await syncLeagues(tx, { listed, firstRun: false }).catch(
        (thrown: unknown) => thrown,
      )
      return { error, rows: await tx.select().from(leagues) }
    })
    expect(error).toBeInstanceOf(ReferenceDataError)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.active).toBe(true)
  })

  test('refuses a name listed twice, names it and writes nothing', async () => {
    const { error, rows } = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Old' })
      const error = await syncLeagues(tx, {
        listed: [...ninja(['Standard', 'Twice']), onlyTrade2('Twice')],
        firstRun: false,
      }).catch((thrown: unknown) => thrown)
      return { error, rows: await tx.select().from(leagues) }
    })
    expect(error).toBeInstanceOf(ReferenceDataError)
    expect((error as Error).message).toContain('"Twice" is listed twice')
    expect(rows.map(row => [row.name, row.active])).toEqual([['Old', true]])
  })

  test('control: without the bad entry, Old is deactivated', async () => {
    const row = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Old' })
      await syncLeagues(tx, { listed: ninja(['Standard']), firstRun: false })
      return rowOf(tx, 'Old')
    })
    expect(row?.active).toBe(false)
  })

  test('a failing insert rolls the deactivation back', async () => {
    const { error, row } = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Old' })
      const error = await syncLeagues(tx, {
        listed: [...ninja(['Standard']), onlyTrade2('Bad\u0000Name')],
        firstRun: false,
      }).catch((thrown: unknown) => thrown)
      return { error, row: await rowOf(tx, 'Old') }
    })
    expect(JSON.stringify(error, ['cause', 'code'])).toContain('22021')
    expect(row?.active).toBe(true)
  })

  test('counts every listed league as written', async () => {
    const result = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Old' })
      await insertLeague(tx, { name: 'A' })
      return syncLeagues(tx, {
        listed: ninja(['A', 'B', 'C']),
        firstRun: false,
      })
    })
    expect(result.written).toBe(3)
    expect(result.inserted.map(league => league.name)).toEqual(['B', 'C'])
    expect(result.deactivated).toEqual(['Old'])
  })
})

describe('linkGameVersions', () => {
  test('only touches the named leagues', async () => {
    const { unlinked, named, other } = await withLeaguesRollback(
      db,
      async tx => {
        await addVersions(tx)
        await insertLeague(tx, { name: 'A', startsAt: RITES })
        await insertLeague(tx, { name: 'B', startsAt: RITES })
        const unlinked = await linkGameVersions(tx, ['A'])
        return {
          unlinked,
          named: await versionOf(tx, 'A'),
          other: await versionOf(tx, 'B'),
        }
      },
    )
    expect(unlinked).toEqual([])
    expect(named).toBe('0.5.5')
    expect(other).toBeNull()
  })
})

describe('setLeagueStart', () => {
  test('setLeagueStart sets the start, clears the estimate flag and links the version', async () => {
    const { result, row } = await withLeaguesRollback(db, async tx => {
      await addVersions(tx)
      await insertLeague(tx, { name: 'Forbidden Rites' })
      const result = await setLeagueStart(tx, {
        name: 'Forbidden Rites',
        startsAt: RITES,
      })
      return { result, row: await rowOf(tx, 'Forbidden Rites') }
    })
    expect(result.gameVersion).toBe('0.5.5')
    expect(result.league).toMatchObject({
      startsAt: RITES,
      startsAtEstimated: false,
    })
    expect(row).toMatchObject({ startsAt: RITES, startsAtEstimated: false })
  })

  test.each(['Nope', 'forbidden rites'])(
    '%s is an unknown league and nothing is written',
    async name => {
      const { error, rows } = await withLeaguesRollback(db, async tx => {
        await insertLeague(tx, { name: 'Forbidden Rites' })
        const error = await setLeagueStart(tx, {
          name,
          startsAt: RITES,
        }).catch((thrown: unknown) => thrown)
        return { error, rows: await tx.select().from(leagues) }
      })
      expect(error).toBeInstanceOf(ReferenceDataError)
      expect((error as Error).message).toContain('unknown league')
      expect(rows).toHaveLength(1)
      expect(rows[0]?.startsAt).toBeNull()
    },
  )

  test('an invalid date is a RangeError and nothing is written', async () => {
    const { error, row } = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Forbidden Rites' })
      const error = await setLeagueStart(tx, {
        name: 'Forbidden Rites',
        startsAt: new Date(Number.NaN),
      }).catch((thrown: unknown) => thrown)
      return { error, row: await rowOf(tx, 'Forbidden Rites') }
    })
    expect(error).toBeInstanceOf(RangeError)
    expect(row).toMatchObject({ startsAt: null, startsAtEstimated: true })
  })

  test('a league of another realm with that name is unknown and untouched', async () => {
    const { error, row } = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Settlers', realm: 'pc' })
      const error = await setLeagueStart(tx, {
        name: 'Settlers',
        startsAt: RITES,
      }).catch((thrown: unknown) => thrown)
      return { error, row: await rowOf(tx, 'Settlers', 'pc') }
    })
    expect(error).toBeInstanceOf(ReferenceDataError)
    expect(row?.startsAt).toBeNull()
  })

  test('correcting a start to before every version removes the version', async () => {
    const { first, second } = await withLeaguesRollback(db, async tx => {
      await addVersions(tx)
      await insertLeague(tx, { name: 'Forbidden Rites' })
      const first = await setLeagueStart(tx, {
        name: 'Forbidden Rites',
        startsAt: RITES,
      })
      const second = await setLeagueStart(tx, {
        name: 'Forbidden Rites',
        startsAt: EARLY,
      })
      return { first: first.gameVersion, second: second.gameVersion }
    })
    expect(first).toBe('0.5.5')
    expect(second).toBeNull()
  })

  test('a later sync leaves the hand-set start alone', async () => {
    const row = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Forbidden Rites' })
      await setLeagueStart(tx, { name: 'Forbidden Rites', startsAt: RITES })
      await syncLeagues(tx, {
        listed: ninja(['Forbidden Rites'], later),
        firstRun: false,
      })
      return rowOf(tx, 'Forbidden Rites')
    })
    expect(row).toMatchObject({ startsAt: RITES, startsAtEstimated: false })
  })

  test('a hand-set start can be corrected by hand', async () => {
    const corrected = new Date('2026-09-05T00:00:00Z')
    const row = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Forbidden Rites' })
      await setLeagueStart(tx, { name: 'Forbidden Rites', startsAt: RITES })
      await setLeagueStart(tx, { name: 'Forbidden Rites', startsAt: corrected })
      return rowOf(tx, 'Forbidden Rites')
    })
    expect(row?.startsAt).toEqual(corrected)
  })

  test('a start before every version has no version', async () => {
    const result = await withLeaguesRollback(db, async tx => {
      await addVersions(tx)
      await insertLeague(tx, { name: 'Early' })
      return setLeagueStart(tx, { name: 'Early', startsAt: EARLY })
    })
    expect(result.gameVersion).toBeNull()
  })
})

describe('findLeagueState', () => {
  test('importedAt is lastSeenAt when the league was listed, else null', async () => {
    const { seen, unseen } = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, {
        name: 'Runes of Aldur',
        startsAt: ALDUR,
        lastSeenAt: seenAt,
      })
      await insertLeague(tx, { name: 'Forbidden Rites', startsAt: RITES })
      return {
        seen: await findLeagueState(tx, { name: 'Runes of Aldur' }),
        unseen: await findLeagueState(tx, { name: 'Forbidden Rites' }),
      }
    })
    expect(seen?.importedAt).toEqual(seenAt)
    expect(unseen?.importedAt).toBeNull()
  })

  test('returns the league id', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Runes of Aldur', startsAt: ALDUR })
      return findLeagueState(tx, { name: 'Runes of Aldur' })
    })
    expect(state?.id).toMatch(/^[0-9a-f-]{36}$/)
  })

  test('current league is the latest-started active softcore league', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Runes of Aldur', startsAt: ALDUR })
      await insertLeague(tx, { name: 'Forbidden Rites', startsAt: RITES })
      return findLeagueState(tx, { now: seenAt })
    })
    expect(state?.name).toBe('Forbidden Rites')
  })

  test('ties on the start go to the first name', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      for (const name of ['C', 'A', 'B']) {
        await insertLeague(tx, { name, startsAt: RITES })
      }
      return findLeagueState(tx, { now: seenAt })
    })
    expect(state?.name).toBe('A')
  })

  test('the latest hardcore start is skipped for the latest softcore one', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Runes of Aldur', startsAt: ALDUR })
      await insertLeague(tx, { name: 'HC Forbidden Rites', startsAt: RITES })
      return findLeagueState(tx, { now: seenAt })
    })
    expect(state?.name).toBe('Runes of Aldur')
  })

  test('the latest inactive start is skipped for the next active one', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Runes of Aldur', startsAt: ALDUR })
      await insertLeague(tx, {
        name: 'Ended',
        active: false,
        startsAt: RITES,
      })
      return findLeagueState(tx, { now: seenAt })
    })
    expect(state?.name).toBe('Runes of Aldur')
  })

  test('a league that has not started yet is not current', async () => {
    const { before, atStart } = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Runes of Aldur', startsAt: ALDUR })
      await insertLeague(tx, { name: 'Forbidden Rites', startsAt: RITES })
      return {
        before: await findLeagueState(tx, {
          now: new Date(RITES.getTime() - 1),
        }),
        atStart: await findLeagueState(tx, { now: RITES }),
      }
    })
    expect(before?.name).toBe('Runes of Aldur')
    expect(atStart?.name).toBe('Forbidden Rites')
  })

  test('a league of another realm is never current', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Runes of Aldur', startsAt: ALDUR })
      await insertLeague(tx, { name: 'Settlers', realm: 'pc', startsAt: RITES })
      return findLeagueState(tx, { now: seenAt })
    })
    expect(state?.name).toBe('Runes of Aldur')
  })

  test('a name is looked up among the poe2 leagues only', async () => {
    const { other, same } = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Settlers', realm: 'pc', startsAt: RITES })
      await insertLeague(tx, { name: 'Standard', realm: 'pc', startsAt: RITES })
      await insertLeague(tx, { name: 'Standard' })
      return {
        other: await findLeagueState(tx, { name: 'Settlers' }),
        same: await findLeagueState(tx, { name: 'Standard' }),
      }
    })
    expect(other).toBeUndefined()
    expect(same).toMatchObject({ realm: 'poe2', startsAt: null })
  })

  test('a league with no start is never current', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Standard' })
      return findLeagueState(tx, { now: seenAt })
    })
    expect(state).toBeUndefined()
  })

  test('no leagues, no current league', async () => {
    const state = await withLeaguesRollback(db, async tx =>
      findLeagueState(tx, { now: seenAt }),
    )
    expect(state).toBeUndefined()
  })

  test('a named league is found even inactive and hardcore', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, {
        name: 'HC Runes of Aldur',
        active: false,
        startsAt: ALDUR,
      })
      return findLeagueState(tx, { name: 'HC Runes of Aldur' })
    })
    expect(state).toMatchObject({
      name: 'HC Runes of Aldur',
      realm: 'poe2',
      active: false,
      hardcore: true,
      startsAt: ALDUR,
    })
  })

  test('an unknown name is undefined', async () => {
    const state = await withLeaguesRollback(db, async tx =>
      findLeagueState(tx, { name: 'Nope' }),
    )
    expect(state).toBeUndefined()
  })

  test('gameVersion is the linked label, or null', async () => {
    const { linked, unlinked } = await withLeaguesRollback(db, async tx => {
      await addVersions(tx)
      await insertLeague(tx, { name: 'Forbidden Rites', startsAt: RITES })
      await insertLeague(tx, { name: 'Early', startsAt: EARLY })
      await linkGameVersions(tx)
      return {
        linked: await findLeagueState(tx, { name: 'Forbidden Rites' }),
        unlinked: await findLeagueState(tx, { name: 'Early' }),
      }
    })
    expect(linked?.gameVersion).toBe('0.5.5')
    expect(unlinked?.gameVersion).toBeNull()
  })
})

describe('leagueDayOf', () => {
  test("leagueDayOf reads the league's start", async () => {
    const day = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Forbidden Rites', startsAt: RITES })
      return leagueDayOf(
        tx,
        'Forbidden Rites',
        new Date('2026-09-06T20:00:00Z'),
      )
    })
    expect(day).toBe(3)
  })

  test('a league with no start has no day', async () => {
    const day = await withLeaguesRollback(db, async tx => {
      await insertLeague(tx, { name: 'Standard' })
      return leagueDayOf(tx, 'Standard', RITES)
    })
    expect(day).toBeNull()
  })

  test('an unknown league is a ReferenceDataError', async () => {
    const error = await withLeaguesRollback(db, async tx =>
      leagueDayOf(tx, 'Nope', RITES).catch((thrown: unknown) => thrown),
    )
    expect(error).toBeInstanceOf(ReferenceDataError)
  })
})
