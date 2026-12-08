import type { ExchangeOverview, Poe2scoutItem } from '@poe2/sources'
import { beforeAll, describe, expect, test } from 'vitest'
import { linkItems } from './identity.ts'
import {
  NO_UNIT_MARKET_PATHS,
  PIN_FRAGMENT_IDS,
  PIN_IDS,
  PIN_PATHS,
  UNLISTED_PATH,
} from './pins/keep.ts'
import { DIVINE_PATH } from './rates.ts'
import { line } from './test-builders.ts'
import { loadPins, type Pins } from './test-pins.ts'

const ninjaOf = (...ids: string[]): ExchangeOverview[] => [
  { core: null, lines: ids.map(id => line(id, 1)) },
]

function scoutItem(
  apiId: string | null,
  baseItemTypeId: string | null,
): Poe2scoutItem {
  return {
    itemId: 1,
    apiId,
    baseItemTypeId,
    text: apiId ?? 'unique',
    category: 'currency',
    currentPrice: 1,
  }
}

describe('linkItems', () => {
  test('links a poe.ninja id to the poe2scout item with the same apiId and to its GGG path', () => {
    const links = linkItems({
      ninja: ninjaOf('divine'),
      scout: [scoutItem('divine', DIVINE_PATH)],
      gggPaths: [DIVINE_PATH],
    })
    expect(links.items.get('divine')).toEqual({
      tradeId: 'divine',
      path: DIVINE_PATH,
      sources: { 'poe-ninja': true, poe2scout: true, ggg: true },
    })
    expect(links.unmatched).toEqual({ ninja: [], scout: [], ggg: [], path: [] })
  })

  test('takes the path from the poe2scout input, not from a table: another baseItemTypeId gives another link', () => {
    const links = linkItems({
      ninja: ninjaOf('divine'),
      scout: [scoutItem('divine', 'Metadata/X')],
      gggPaths: [DIVINE_PATH],
    })
    expect(links.items.get('divine')).toMatchObject({
      path: 'Metadata/X',
      sources: { ggg: false },
    })
    expect(links.unmatched.ggg).toEqual([DIVINE_PATH])
  })

  test('keeps a poe.ninja id with no poe2scout item as an item and lists it in unmatched.ninja', () => {
    const links = linkItems({
      ninja: ninjaOf('ravens-reflection'),
      scout: [],
      gggPaths: [],
    })
    expect(links.items.get('ravens-reflection')).toEqual({
      tradeId: 'ravens-reflection',
      path: null,
      sources: { 'poe-ninja': true, poe2scout: false, ggg: false },
    })
    expect(links.unmatched.ninja).toEqual(['ravens-reflection'])
  })

  test('lists a poe2scout apiId absent from poe.ninja in unmatched.scout and a GGG path no item claims in unmatched.ggg', () => {
    const links = linkItems({
      ninja: [],
      scout: [scoutItem('rune-x', 'Metadata/Rune')],
      gggPaths: [UNLISTED_PATH, 'Metadata/Rune'],
    })
    expect(links.items.get('rune-x')?.sources).toEqual({
      'poe-ninja': false,
      poe2scout: true,
      ggg: true,
    })
    expect(links.unmatched.scout).toEqual(['rune-x'])
    expect(links.unmatched.ggg).toEqual([UNLISTED_PATH])
  })

  test('gives an apiId with no path a null path, lists it in unmatched.path, without a conflict', () => {
    const links = linkItems({
      ninja: [],
      scout: [scoutItem('bear-talisman', null)],
      gggPaths: [],
    })
    expect(links.items.get('bear-talisman')).toMatchObject({
      path: null,
      sources: { ggg: false },
    })
    expect(links.unmatched.path).toEqual(['bear-talisman'])
    expect(links.conflicts).toEqual({ paths: [], ids: [] })
  })

  test('keeps an apiId out of unmatched.path when another of its items gives a path', () => {
    const links = linkItems({
      ninja: [],
      scout: [scoutItem('alch', null), scoutItem('alch', 'P')],
      gggPaths: [],
    })
    expect(links.items.get('alch')).toMatchObject({ path: 'P' })
    expect(links.unmatched.path).toEqual([])
  })

  test('links a path claimed by two apiIds to neither and lists the conflict', () => {
    const links = linkItems({
      ninja: [],
      scout: [scoutItem('b', 'P'), scoutItem('a', 'P')],
      gggPaths: ['P'],
    })
    expect(links.items.get('a')?.path).toBeNull()
    expect(links.items.get('b')?.path).toBeNull()
    expect(links.conflicts.paths).toEqual([{ path: 'P', ids: ['a', 'b'] }])
    expect(links.unmatched.ggg).toEqual(['P'])
  })

  test('links an apiId with two paths to nothing and lists the conflict', () => {
    const links = linkItems({
      ninja: [],
      scout: [scoutItem('a', 'Q'), scoutItem('a', 'P')],
      gggPaths: [],
    })
    expect(links.items.get('a')?.path).toBeNull()
    expect(links.conflicts.ids).toEqual([{ id: 'a', paths: ['P', 'Q'] }])
  })

  test('keeps one item for an apiId repeated with the same path, and for an id in several overviews', () => {
    const links = linkItems({
      ninja: [...ninjaOf('a'), ...ninjaOf('a'), ...ninjaOf('a')],
      scout: [scoutItem('a', 'P'), scoutItem('a', 'P'), scoutItem('a', 'P')],
      gggPaths: [],
    })
    expect([...links.items.keys()]).toEqual(['a'])
    expect(links.items.get('a')?.path).toBe('P')
    expect(links.conflicts).toEqual({ paths: [], ids: [] })
  })

  test('skips and counts poe2scout items with no apiId', () => {
    const links = linkItems({
      ninja: [],
      scout: [scoutItem(null, null), scoutItem('a', null)],
      gggPaths: [],
    })
    expect([...links.items.keys()]).toEqual(['a'])
    expect(links.skippedWithoutId).toBe(1)
  })

  test('gives the same output for any input order', () => {
    const ninja = ['c', 'a', 'x']
    const scout = [
      scoutItem('a', 'P1'),
      scoutItem('b', 'P2'),
      scoutItem('d', 'P2'),
      scoutItem('c', null),
    ]
    const paths = ['P1', 'P2', 'P3', 'P0']
    const run = (order: (list: readonly unknown[]) => number[]) => {
      const pick = <T>(list: readonly T[]) =>
        order(list).map(at => list[at] as T)
      const links = linkItems({
        ninja: ninjaOf(...pick(ninja)),
        scout: pick(scout),
        gggPaths: pick(paths),
      })
      return { ...links, items: [...links.items] }
    }
    const forward = (list: readonly unknown[]) => list.map((_x, at) => at)
    const backward = (list: readonly unknown[]) => forward(list).reverse()
    const rotated = (list: readonly unknown[]) =>
      forward(list).map(at => (at + 1) % list.length)
    expect(run(backward)).toEqual(run(forward))
    expect(run(rotated)).toEqual(run(forward))
  })
})

describe('linkItems on the pinned recordings', () => {
  let pins: Pins
  let gggPaths: Set<string>
  beforeAll(async () => {
    pins = await loadPins()
    if (pins.gggHour.status !== 'published') throw new Error('not published')
    gggPaths = new Set(pins.gggHour.markets.flatMap(({ pair }) => pair))
  })

  const links = () =>
    linkItems({
      ninja: [pins.ninjaCurrency.data, pins.ninjaFragments.data],
      scout: pins.scoutItems.data,
      gggPaths,
    })

  test('on the pinned recordings every poe.ninja id, poe2scout apiId and GGG path is in items or unmatched', () => {
    const { items, unmatched } = links()
    const ninjaIds = [pins.ninjaCurrency, pins.ninjaFragments].flatMap(
      ({ data }) => data.lines.map(each => each.id),
    )
    for (const id of ninjaIds) expect(items.has(id), id).toBe(true)
    for (const { apiId } of pins.scoutItems.data) {
      if (apiId !== null) expect(items.has(apiId), apiId).toBe(true)
    }
    const linked = new Set(
      [...items.values()].flatMap(item =>
        item.path === null ? [] : [item.path],
      ),
    )
    for (const path of gggPaths) {
      expect(linked.has(path) || unmatched.ggg.includes(path), path).toBe(true)
    }
    const unpathed = pins.scoutItems.data.flatMap(
      ({ apiId, baseItemTypeId }) =>
        apiId !== null && baseItemTypeId === null ? [apiId] : [],
    )
    expect(unpathed.length).toBeGreaterThan(0)
    expect(unmatched.path).toEqual([...new Set(unpathed)].sort())
    expect(items.get('divine')).toMatchObject({
      path: DIVINE_PATH,
      sources: { 'poe-ninja': true, poe2scout: true, ggg: true },
    })
  })

  test('on the pinned keep-lists unmatched holds exactly the ids and paths a source really lacks', () => {
    const { unmatched, conflicts } = links()
    const keptIds = new Set<string>(PIN_IDS)
    const keptPaths = new Set<string>(PIN_PATHS)
    const fragmentIds = new Set<string>(PIN_FRAGMENT_IDS)
    expect(
      unmatched.ninja.filter(id => keptIds.has(id) || fragmentIds.has(id)),
    ).toEqual(['ravens-reflection'])
    expect(unmatched.scout.filter(id => keptIds.has(id))).toEqual([
      'bear-talisman',
      'primate-talisman',
      'stag-talisman',
    ])
    expect(unmatched.ggg.filter(path => keptPaths.has(path))).toEqual([
      UNLISTED_PATH,
    ])
    expect(
      NO_UNIT_MARKET_PATHS.every(path => !unmatched.ggg.includes(path)),
    ).toBe(true)
    expect(conflicts).toEqual({ paths: [], ids: [] })
  })
})
