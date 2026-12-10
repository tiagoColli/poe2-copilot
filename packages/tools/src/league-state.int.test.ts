import { loadDatabaseConfig, loadEnvFile } from '@poe2/core'
import { gameVersions, leagues, linkGameVersions, type Db } from '@poe2/db'
import { createTestDb, withLeaguesRollback } from '@poe2/db/testing'
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest'
import { ToolError } from './define.ts'
import { registry } from './index.ts'
import { leagueState, leagueStateOf } from './league-state.ts'
import { testToolContext } from './test-context.ts'

vi.setConfig({ testTimeout: 30_000 })

loadEnvFile(process.env)
const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

afterAll(async () => {
  await handle.close()
})

afterEach(() => {
  vi.useRealTimers()
})

const RITES = new Date('2026-09-04T20:00:00Z')
const ALDUR = new Date('2026-05-29T00:00:00Z')

async function seed(tx: Db): Promise<void> {
  await tx.execute("select pg_advisory_xact_lock(hashtext('game_versions'))")
  await tx.insert(gameVersions).values([
    {
      version: '0.5.0',
      releasedAt: new Date('2026-05-21T23:30:00Z'),
      releasedAtEstimated: false,
    },
    {
      version: '0.5.5',
      releasedAt: new Date('2026-09-02T22:36:00Z'),
      releasedAtEstimated: false,
    },
  ])
  await tx.insert(leagues).values([
    {
      name: 'Forbidden Rites',
      realm: 'poe2',
      active: true,
      startsAt: RITES,
      startsAtEstimated: false,
      lastSeenAt: new Date('2026-09-01T10:00:00Z'),
    },
    {
      name: 'HC Runes of Aldur',
      realm: 'poe2',
      active: false,
      hardcore: true,
      startsAt: ALDUR,
      startsAtEstimated: false,
    },
    { name: 'Standard', realm: 'poe2', active: true },
  ])
  await linkGameVersions(tx)
}

const T1 = {
  league: 'Forbidden Rites',
  realm: 'poe2',
  active: true,
  day: 1,
  startsAt: '2026-09-04T20:00:00.000Z',
  startsAtEstimated: false,
  gameVersion: '0.5.5',
  origins: [
    {
      source: 'league list',
      importedAt: '2026-09-01T10:00:00.000Z',
      league: 'Forbidden Rites',
    },
  ],
}

describe('league_state', () => {
  test('returns the current league with its day, version and estimate flag', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      await seed(tx)
      return leagueStateOf(tx, {}, new Date('2026-09-05T19:59:00Z'))
    })
    expect(state).toEqual(T1)
  })

  test('a trade2-only league with an estimated start claims no poe.ninja and is unreviewed', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      await seed(tx)
      await tx.insert(leagues).values({
        name: 'Trade Only',
        realm: 'poe2',
        active: false,
        startsAt: new Date('2026-09-02T00:00:00Z'),
        startsAtEstimated: true,
        lastSeenAt: new Date('2026-09-02T00:00:00Z'),
      })
      return leagueStateOf(
        tx,
        { league: 'Trade Only' },
        new Date('2026-09-05T00:00:00Z'),
      )
    })
    expect(state.origins).toEqual([
      {
        source: 'league list',
        importedAt: '2026-09-02T00:00:00.000Z',
        league: 'Trade Only',
        status: 'unreviewed',
      },
    ])
  })

  test('a league no source listed has no origin', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      await seed(tx)
      return leagueStateOf(
        tx,
        { league: 'Standard' },
        new Date('2026-09-05T00:00:00Z'),
      )
    })
    expect(state.origins).toEqual([])
  })

  test('day 2 begins 24 h after the start', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      await seed(tx)
      return leagueStateOf(tx, {}, new Date('2026-09-05T20:00:00Z'))
    })
    expect(state.day).toBe(2)
  })

  test('an estimated start is flagged', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      await seed(tx)
      await tx.insert(leagues).values({
        name: 'Fate of the Vaal',
        realm: 'poe2',
        active: true,
        startsAt: new Date('2026-12-11T21:05:00Z'),
        startsAtEstimated: true,
      })
      return leagueStateOf(tx, {}, new Date('2026-12-12T00:00:00Z'))
    })
    expect(state).toMatchObject({
      league: 'Fate of the Vaal',
      startsAtEstimated: true,
      day: 1,
    })
  })

  test('a league set to start later is not current, and has no day when named', async () => {
    const { current, named } = await withLeaguesRollback(db, async tx => {
      await seed(tx)
      await tx.insert(leagues).values({
        name: 'Fate of the Vaal',
        realm: 'poe2',
        active: true,
        startsAt: new Date('2026-12-11T20:00:00Z'),
        startsAtEstimated: false,
      })
      const now = new Date('2026-12-11T19:59:59Z')
      return {
        current: await leagueStateOf(tx, {}, now),
        named: await leagueStateOf(tx, { league: 'Fate of the Vaal' }, now),
      }
    })
    expect(current).toMatchObject({ league: 'Forbidden Rites', day: 98 })
    expect(named).toMatchObject({
      league: 'Fate of the Vaal',
      day: null,
      startsAt: '2026-12-11T20:00:00.000Z',
      startsAtEstimated: false,
    })
  })

  test('a named ended league is returned with active false', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      await seed(tx)
      return leagueStateOf(tx, { league: 'HC Runes of Aldur' }, RITES)
    })
    expect(state).toMatchObject({
      league: 'HC Runes of Aldur',
      active: false,
      day: 99,
      gameVersion: '0.5.0',
    })
  })

  test('an unknown league is a ToolError naming it', async () => {
    const error = await withLeaguesRollback(db, async tx => {
      await seed(tx)
      return leagueStateOf(tx, { league: 'Nope' }, RITES).catch(
        (thrown: unknown) => thrown,
      )
    })
    expect(error).toBeInstanceOf(ToolError)
    expect((error as Error).message).toBe('Unknown league: Nope')
  })

  test('no current league is a ToolError', async () => {
    const error = await withLeaguesRollback(db, async tx =>
      leagueStateOf(tx, {}, RITES).catch((thrown: unknown) => thrown),
    )
    expect(error).toBeInstanceOf(ToolError)
    expect((error as Error).message).toBe(
      'No current league: no active softcore league has started',
    )
  })

  test('a named league with no start has no day, start or estimate', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      await seed(tx)
      return leagueStateOf(tx, { league: 'Standard' }, RITES)
    })
    expect(state).toMatchObject({
      day: null,
      startsAt: null,
      startsAtEstimated: null,
      gameVersion: null,
    })
  })

  test('an unlinked league has no game version', async () => {
    const state = await withLeaguesRollback(db, async tx => {
      await tx.insert(leagues).values({
        name: 'Early',
        realm: 'poe2',
        active: true,
        startsAt: new Date('2020-01-01T00:00:00Z'),
      })
      return leagueStateOf(tx, {}, RITES)
    })
    expect(state).toMatchObject({ league: 'Early', gameVersion: null })
  })

  test('through the registry, the handler reads the clock', async () => {
    const result = await withLeaguesRollback(db, async tx => {
      await seed(tx)
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-09-05T19:59:00Z'))
      const result = await registry.call(
        'league_state',
        {},
        testToolContext({ db: tx }),
      )
      vi.useRealTimers()
      return result
    })
    expect(result).toEqual({ kind: 'ok', value: T1 })
    expect(
      result.kind === 'ok' && leagueState.output.parse(result.value),
    ).toBeTruthy()
  })
})
