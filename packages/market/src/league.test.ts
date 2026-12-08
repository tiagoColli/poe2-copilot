import { beforeAll, describe, expect, test } from 'vitest'
import {
  resolveLeague,
  UnknownLeagueError,
  type NinjaLeague,
} from './league.ts'
import { loadPins, type Pins } from './test-pins.ts'

const forbiddenRites = { id: 'forbidden-rites', name: 'Forbidden Rites' }
const hardcore = { id: 'hc-fr', name: 'HC Forbidden Rites' }
const standard = { id: 'Standard', name: 'Standard' }
const ninja: NinjaLeague[] = [forbiddenRites, hardcore, standard]
const scout = [{ name: 'Forbidden Rites' }, { name: 'Standard' }]

function unknownLeague(run: () => unknown): UnknownLeagueError {
  try {
    run()
  } catch (error) {
    if (error instanceof UnknownLeagueError) return error
    throw error
  }
  throw new Error('did not throw')
}

describe('resolveLeague', () => {
  test("without a name returns poe.ninja's first league and its name in each source", () => {
    expect(resolveLeague({ ninja, scout })).toEqual({
      league: forbiddenRites,
      names: {
        'poe-ninja': forbiddenRites,
        poe2scout: 'Forbidden Rites',
        ggg: 'Forbidden Rites',
      },
    })
  })

  test("with a name matches poe.ninja's name, then its id, exactly", () => {
    expect(resolveLeague({ ninja, scout, named: 'Standard' }).league).toBe(
      standard,
    )
    expect(resolveLeague({ ninja, scout, named: 'hc-fr' }).league).toBe(
      hardcore,
    )
    const crossed = [
      { id: 'a', name: 'Alpha' },
      { id: 'Alpha', name: 'Beta' },
    ]
    expect(resolveLeague({ ninja: crossed, named: 'Alpha' }).league).toBe(
      crossed[0],
    )
  })

  test('matches poe2scout and GGG on the league name when the id differs', () => {
    const { names } = resolveLeague({ ninja, scout, named: 'forbidden-rites' })
    expect(names.poe2scout).toBe('Forbidden Rites')
    expect(names.ggg).toBe('Forbidden Rites')
  })

  test.each(['forbidden rites', '', ' Standard'])(
    "throws UnknownLeagueError listing poe.ninja's names for the unknown name %j",
    named => {
      const error = unknownLeague(() => resolveLeague({ ninja, named }))
      expect(error.requested).toBe(named)
      expect(error.validNames).toEqual([
        'Forbidden Rites',
        'HC Forbidden Rites',
        'Standard',
      ])
      expect(error.message).toContain('HC Forbidden Rites')
    },
  )

  test('throws with no valid names when poe.ninja lists no league', () => {
    const error = unknownLeague(() => resolveLeague({ ninja: [] }))
    expect(error.validNames).toEqual([])
    expect(error.requested).toBeUndefined()
  })

  test.each([
    ['poe2scout lists other leagues', { scout: [{ name: 'Standard' }] }],
    ['poe2scout lists none', { scout: [] }],
    ['poe2scout was not fetched', {}],
    ['poe2scout is undefined', { scout: undefined }],
  ])('reports poe2scout null without an error when %s', (_case, input) => {
    expect(resolveLeague({ ninja, ...input }).names.poe2scout).toBeNull()
  })

  test("takes poe.ninja's order, not poe2scout's current flag", () => {
    const crowded = [
      { name: 'Z', isCurrent: true },
      { name: 'Y', isCurrent: true },
      { name: 'Forbidden Rites', isCurrent: false },
    ]
    expect(resolveLeague({ ninja, scout: crowded }).league).toBe(forbiddenRites)
  })
})

describe('resolveLeague on the pinned recordings', () => {
  let pins: Pins
  beforeAll(async () => {
    pins = await loadPins()
  })

  test('names the pinned league in all three sources', () => {
    const { league, names } = resolveLeague({
      ninja: pins.ninjaLeagues.data,
      scout: pins.scoutLeagues.data,
    })
    expect(league.name).toBe('Forbidden Rites')
    expect(names.poe2scout).toBe('Forbidden Rites')
    expect(names.ggg).toBe('Forbidden Rites')
  })
})
