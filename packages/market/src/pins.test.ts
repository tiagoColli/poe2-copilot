import { beforeAll, describe, expect, test } from 'vitest'
import {
  NO_UNIT_MARKET_PATHS,
  PIN_FRAGMENT_IDS,
  PIN_HOUR,
  PIN_IDS,
  PIN_ITEM_PATHS,
  PIN_LEAGUE,
  UNLISTED_PATH,
} from './pins/keep.ts'
import { DIVINE_PATH, EXALTED_PATH } from './rates.ts'
import { loadPins, type Pins } from './test-pins.ts'

let pins: Pins

beforeAll(async () => {
  pins = await loadPins()
})

function gggPublished(): Extract<Pins['gggHour'], { status: 'published' }> {
  if (pins.gggHour.status !== 'published') throw new Error('hour not published')
  return pins.gggHour
}

/** The items each GGG item trades against, within the pinned league. */
function partners(): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>()
  for (const { pair } of gggPublished().markets) {
    const [first, second] = pair
    result.set(first, (result.get(first) ?? new Set()).add(second))
    result.set(second, (result.get(second) ?? new Set()).add(first))
  }
  return result
}

describe('every pinned recording parses through its adapter and holds the cases the tests need', () => {
  test('poe.ninja leagues list at least two, the pin league first (E8)', () => {
    const { data } = pins.ninjaLeagues
    expect(data.length).toBeGreaterThanOrEqual(2)
    expect(data[0]?.name).toBe(PIN_LEAGUE)
  })

  test('poe.ninja Currency is priced in divine, with its own exalted rate and a line per listing currency (E9)', () => {
    const { core, lines } = pins.ninjaCurrency.data
    expect(core?.primary).toBe('divine')
    expect(core?.rates.exalted).toBeGreaterThan(0)
    const ids = lines.map(line => line.id)
    for (const id of PIN_IDS.slice(0, 10)) expect(ids).toContain(id)
  })

  test('poe.ninja Fragments holds ravens-reflection, which poe2scout does not list (E10)', () => {
    const ids = pins.ninjaFragments.data.lines.map(line => line.id)
    expect(ids).toEqual(expect.arrayContaining(PIN_FRAGMENT_IDS))
    expect(PIN_IDS).toContain('ravens-reflection')
    const scoutIds = pins.scoutItems.data.map(item => item.apiId)
    expect(scoutIds).not.toContain('ravens-reflection')
  })

  test('poe.ninja UniqueWeapons holds a line with one listing and its own core (E11)', () => {
    const { core, lines } = pins.ninjaUniqueWeapons.data
    expect(lines.some(line => line.listingCount <= 1)).toBe(true)
    expect(core?.rates.exalted).toBeGreaterThan(0)
  })

  test('poe2scout leagues hold the pin league on exalted, with two current leagues (E12)', () => {
    const { data } = pins.scoutLeagues
    expect(data.find(league => league.name === PIN_LEAGUE)?.baseCurrency).toBe(
      'exalted',
    )
    expect(data.filter(league => league.isCurrent).length).toBeGreaterThan(1)
  })

  test('poe2scout items map divine and exalted to their GGG paths and hold an id with no path, one only poe2scout lists and one with no id (E13)', () => {
    const items = pins.scoutItems.data
    const pathOf = (apiId: string) =>
      items.find(item => item.apiId === apiId)?.baseItemTypeId
    expect(pathOf('divine')).toBe(DIVINE_PATH)
    expect(pathOf('exalted')).toBe(EXALTED_PATH)
    expect(
      items.some(item => item.apiId !== null && item.baseItemTypeId === null),
    ).toBe(true)
    expect(items.some(item => item.apiId === null)).toBe(true)
    const ninjaIds = new Set(
      [pins.ninjaCurrency, pins.ninjaFragments].flatMap(({ data }) =>
        data.lines.map(line => line.id),
      ),
    )
    expect(
      items.some(
        item =>
          item.apiId !== null &&
          PIN_IDS.includes(item.apiId) &&
          !ninjaIds.has(item.apiId),
      ),
    ).toBe(true)
  })

  test('the GGG hour is complete, with the div/ex market and an item on both markets, on neither, on exalted only and one poe2scout lacks (E14)', () => {
    const hour = gggPublished()
    expect(hour.hour).toBe(PIN_HOUR)
    expect(hour.nextChangeId).toBe(PIN_HOUR + 3600)
    const byItem = partners()
    expect(byItem.get(DIVINE_PATH)?.has(EXALTED_PATH)).toBe(true)
    const both = [...byItem].filter(
      ([, others]) => others.has(DIVINE_PATH) && others.has(EXALTED_PATH),
    )
    expect(both.length).toBeGreaterThan(0)
    for (const path of NO_UNIT_MARKET_PATHS) {
      const others = byItem.get(path)
      expect(others).toBeDefined()
      expect(others?.has(DIVINE_PATH) || others?.has(EXALTED_PATH)).toBe(false)
    }
    const exaltedOnly = PIN_ITEM_PATHS.filter(path => {
      const others = byItem.get(path)
      return others?.has(EXALTED_PATH) === true && !others.has(DIVINE_PATH)
    })
    expect(exaltedOnly.length).toBeGreaterThan(0)
    expect(byItem.has(UNLISTED_PATH)).toBe(true)
    const scoutPaths = pins.scoutItems.data.map(item => item.baseItemTypeId)
    expect(scoutPaths).not.toContain(UNLISTED_PATH)
  })
})
