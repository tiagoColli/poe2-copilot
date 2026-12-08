import { beforeAll, describe, expect, test } from 'vitest'
import { gggPrices, ninjaExchangePrices, ninjaUniquePrices } from './prices.ts'
import { DIVINE_PATH, EXALTED_PATH } from './rates.ts'
import { MARKET_THRESHOLDS } from './thresholds.ts'
import type { RateUsed } from './types.ts'
import { loadPins, type Pins } from './test-pins.ts'
import {
  core,
  divExMarket,
  FETCHED_AT,
  HOUR,
  line,
  market,
  notPublished,
  published,
  overview,
  uniqueLine,
  uniqueOverview,
} from './test-builders.ts'

function priced<P>(result: { prices: P[] } | { missing: string }): {
  prices: P[]
} {
  if ('missing' in result) throw new Error(`missing ${result.missing}`)
  return result
}

describe('ninjaExchangePrices', () => {
  test("converts each exchange line with its own overview's core and carries that div/ex, 'poe-ninja' and fetchedAt", () => {
    const input = overview(core('divine', { exalted: 350 }), [
      line('alch', 0.5, 20),
    ])
    const result = ninjaExchangePrices(input, 'Currency')
    expect(result).toMatchObject({
      rate: { value: 350, source: 'poe-ninja', fetchedAt: FETCHED_AT },
      unpriced: [],
    })
    expect(priced(result).prices[0]).toEqual({
      id: 'alch',
      name: 'alch',
      category: 'Vaal',
      type: 'Currency',
      primary: 'divine',
      primaryValue: 0.5,
      exalted: 175,
      rate: { value: 350, source: 'poe-ninja', fetchedAt: FETCHED_AT },
      basis: 'value-traded-ex',
      basisValue: 7000,
      confidence: 'high',
    })
  })

  test("gives missing 'no-rates' and no prices when core is null", () => {
    expect(
      ninjaExchangePrices(overview(null, [line('a', 1)]), 'Currency'),
    ).toEqual({ missing: 'no-rates' })
    const unique = uniqueOverview(null, [uniqueLine(1, 1, 5)])
    expect(ninjaUniquePrices(unique, 'UniqueWeapons')).toEqual({
      missing: 'no-rates',
    })
  })

  test('is no-rates when the core lacks the exalted rate of a divine primary', () => {
    const input = overview(core('divine', { chaos: 10 }), [line('a', 1)])
    expect(ninjaExchangePrices(input, 'Currency')).toEqual({
      missing: 'no-rates',
    })
  })

  test('uses factor 1 and no rate when the primary is exalted', () => {
    const input = overview(core('exalted', { divine: 0.0025 }), [line('a', 4)])
    const result = ninjaExchangePrices(input, 'Currency')
    expect(result).toMatchObject({ rate: null })
    expect(priced(result).prices[0]).toMatchObject({ exalted: 4, rate: null })
  })

  test('prices a core without a divine rate when the primary is not divine, with no rate', () => {
    const input = overview(core('chaos', { exalted: 0.05 }), [line('a', 10)])
    const result = ninjaExchangePrices(input, 'Currency')
    expect(result).toMatchObject({ rate: null })
    expect(priced(result).prices[0]).toMatchObject({ exalted: 0.5, rate: null })
  })

  test.each([0, Number.NaN, 1e308])(
    'lists a line of primaryValue %s as unpriced with reason no-price',
    value => {
      const input = overview(core('divine', { exalted: 350 }), [
        line('a', value),
        line('b', 1),
      ])
      const result = ninjaExchangePrices(input, 'Currency')
      expect(result).toMatchObject({
        unpriced: [{ id: 'a', reason: 'no-price' }],
      })
      expect(priced(result).prices.map(price => price.id)).toEqual(['b'])
    },
  )
})

describe('ninjaUniquePrices', () => {
  test('converts two unique overviews with different core.rates each with its own', () => {
    const lines = [uniqueLine(1, 1, 50)]
    const armours = ninjaUniquePrices(
      uniqueOverview(core('divine', { exalted: 357.4 }), lines),
      'UniqueArmours',
    )
    const accessories = ninjaUniquePrices(
      uniqueOverview(core('divine', { exalted: 403.5 }), lines),
      'UniqueAccessories',
    )
    expect(priced(armours).prices[0]).toMatchObject({
      exalted: 357.4,
      type: 'UniqueArmours',
    })
    expect(priced(accessories).prices[0]).toMatchObject({ exalted: 403.5 })
  })

  test('a unique backed by one listing is low, whatever its price', () => {
    const input = uniqueOverview(core('divine', { exalted: 380 }), [
      uniqueLine(1, 5.6e7, 1),
      uniqueLine(2, 1, 10),
    ])
    const { prices } = priced(ninjaUniquePrices(input, 'UniqueWeapons'))
    expect(prices[0]).toMatchObject({
      confidence: 'low',
      basis: 'listings',
      basisValue: 1,
      listingCount: 1,
    })
    expect(prices[0]?.exalted).toBeGreaterThan(1e9)
    expect(prices[1]).toMatchObject({ confidence: 'medium' })
  })

  test('a unique backed by one listing is low even when the listing thresholds would rate it higher', () => {
    const levels = MARKET_THRESHOLDS.ninjaUniqueListings
    const thresholds = MARKET_THRESHOLDS as { ninjaUniqueListings: object }
    thresholds.ninjaUniqueListings = { medium: 0, high: 1 }
    try {
      const input = uniqueOverview(core('divine', { exalted: 380 }), [
        uniqueLine(1, 5, 1),
        uniqueLine(2, 5, 2),
      ])
      const { prices } = priced(ninjaUniquePrices(input, 'UniqueWeapons'))
      expect(prices.map(price => price.confidence)).toEqual(['low', 'high'])
    } finally {
      thresholds.ninjaUniqueListings = levels
    }
  })
})

const FR = 'Forbidden Rites'
const RATE: RateUsed = {
  value: 300,
  source: 'poe-ninja',
  fetchedAt: FETCHED_AT,
}
const X = 'Metadata/X'
const Y = 'Metadata/Y'
const Z = 'Metadata/Z'

function gggPriced(...markets: ReturnType<typeof market>[]) {
  const result = gggPrices(published(markets), FR, RATE)
  if ('missing' in result) throw new Error(result.missing)
  return result
}

describe('gggPrices', () => {
  test('prices a GGG item from its divine market times the given rate and carries that rate', () => {
    const { prices, rate } = gggPriced(market(FR, [X, DIVINE_PATH], [10, 2]))
    expect(rate).toBe(RATE)
    expect(prices.find(price => price.path === X)).toEqual({
      path: X,
      market: 'divine',
      unitsTraded: 10,
      exalted: 60,
      rate: RATE,
      basis: 'exalted-value-hour',
      basisValue: 600,
      confidence: 'low',
    })
  })

  test('reads a divine market in either pair order', () => {
    const { prices } = gggPriced(market(FR, [DIVINE_PATH, X], [2, 10]))
    expect(prices.find(price => price.path === X)).toMatchObject({
      exalted: 60,
      market: 'divine',
    })
  })

  test('prefers the divine market over the exalted one', () => {
    const { prices } = gggPriced(
      market(FR, [X, DIVINE_PATH], [10, 2]),
      market(FR, [X, EXALTED_PATH], [456, 365]),
    )
    expect(prices.find(price => price.path === X)).toMatchObject({
      exalted: 60,
      market: 'divine',
    })
  })

  test('falls back to the exalted market when the divine market has a side that traded 0', () => {
    const { prices } = gggPriced(
      market(FR, [X, DIVINE_PATH], [0, 2]),
      market(FR, [X, EXALTED_PATH], [4, 100]),
    )
    expect(prices.find(price => price.path === X)).toMatchObject({
      exalted: 25,
      market: 'exalted',
      rate: null,
      basisValue: 100,
    })
  })

  test('prices a GGG item with no divine market from its exalted market, with rate null', () => {
    const { prices } = gggPriced(market(FR, [X, EXALTED_PATH], [4, 100]))
    expect(prices).toEqual([
      expect.objectContaining({ path: X, exalted: 25, rate: null }),
    ])
  })

  test('lists a GGG item with neither market in unpriced', () => {
    const { prices, unpriced } = gggPriced(market(FR, [Y, Z], [5, 5]))
    expect(prices).toEqual([])
    expect(unpriced).toEqual([
      { id: Y, reason: 'no-divine-or-exalted-market' },
      { id: Z, reason: 'no-divine-or-exalted-market' },
    ])
  })

  test("prices the divine item from the hour's div/ex market, not from the given rate", () => {
    const { prices } = gggPriced(divExMarket(FR, 184, 58751))
    const divine = prices.find(price => price.path === DIVINE_PATH)
    expect(divine).toMatchObject({
      market: 'exalted',
      rate: null,
      unitsTraded: 184,
    })
    expect(divine?.exalted).toBeCloseTo(319.3, 1)
  })

  test('leaves the exalted item out of prices and unpriced', () => {
    const result = gggPriced(divExMarket(FR, 184, 58751))
    const ids = [
      ...result.prices.map(price => price.path),
      ...result.unpriced.map(entry => entry.id),
    ]
    expect(ids).not.toContain(EXALTED_PATH)
  })

  test('a unit sold once is low confidence at any value', () => {
    const { prices } = gggPriced(market(FR, [X, DIVINE_PATH], [1, 100]))
    expect(prices.find(price => price.path === X)).toMatchObject({
      exalted: 30_000,
      confidence: 'low',
    })
  })

  test('ignores the markets of other leagues', () => {
    const { prices } = gggPriced(
      market(FR, [X, DIVINE_PATH], [10, 2]),
      market('Standard', [Y, DIVINE_PATH], [10, 2]),
    )
    expect(prices.map(price => price.path)).not.toContain(Y)
  })

  test.each([
    [
      published([market('Standard', [X, DIVINE_PATH], [1, 1])], HOUR + 7200),
      'gap',
    ],
    [
      published([market('Standard', [X, DIVINE_PATH], [1, 1])]),
      'league-absent',
    ],
    [notPublished, 'not-published'],
  ] as const)('is missing %# without prices', (hour, missing) => {
    expect(gggPrices(hour, FR, RATE)).toEqual({ missing })
  })

  test.each([0, Number.NaN, -3])(
    'throws a RangeError for the rate %s',
    value => {
      expect(() => gggPrices(published([]), FR, { ...RATE, value })).toThrow(
        RangeError,
      )
    },
  )
})

describe('the pinned recordings', () => {
  let pins: Pins
  beforeAll(async () => {
    pins = await loadPins()
  })

  test('every Currency and Fragments line is in prices or unpriced', () => {
    for (const [input, type] of [
      [pins.ninjaCurrency, 'Currency'],
      [pins.ninjaFragments, 'Fragments'],
    ] as const) {
      const result = ninjaExchangePrices(input, type)
      if ('missing' in result) throw new Error(result.missing)
      expect(result.prices.length + result.unpriced.length).toBe(
        input.data.lines.length,
      )
      expect(result.rate?.value).toBeGreaterThan(0)
    }
  })

  test('every item of the pinned hour except exalted is in prices or unpriced, and an item on both markets is priced from divine', () => {
    const rate = {
      value: 351.2,
      source: 'poe-ninja',
      fetchedAt: FETCHED_AT,
    } as const
    const result = gggPrices(pins.gggHour, 'Forbidden Rites', rate)
    if ('missing' in result) throw new Error(result.missing)
    if (pins.gggHour.status !== 'published') throw new Error('not published')
    const items = new Set(pins.gggHour.markets.flatMap(({ pair }) => pair))
    items.delete(EXALTED_PATH)
    expect(result.prices.length + result.unpriced.length).toBe(items.size)
    const chaos = result.prices.find(
      price => price.path === 'Metadata/Items/Currency/CurrencyRerollRare',
    )
    expect(chaos).toMatchObject({ market: 'divine', rate })
  })

  test('every UniqueWeapons line is priced, and the 1-listing line is low', () => {
    const input = pins.ninjaUniqueWeapons
    const result = priced(ninjaUniquePrices(input, 'UniqueWeapons'))
    expect(result.prices.length).toBe(input.data.lines.length)
    const single = result.prices.filter(price => price.listingCount <= 1)
    expect(single.length).toBeGreaterThan(0)
    for (const price of single) expect(price.confidence).toBe('low')
  })
})
