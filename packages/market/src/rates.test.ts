import { describe, expect, test } from 'vitest'
import { LISTING_CURRENCIES } from './pins/keep.ts'
import { loadPins } from './test-pins.ts'
import { resolveLeague } from './league.ts'
import {
  core,
  divExMarket,
  FETCHED_AT,
  fetched,
  HOUR,
  line,
  market,
  notPublished,
  overview,
  published,
  scoutLeague,
} from './test-builders.ts'
import {
  DIVINE_PATH,
  divExRates,
  EXALTED_PATH,
  gggLeagueMarkets,
  gggRate,
  ninjaRate,
  scoutRate,
} from './rates.ts'

const FR = 'Forbidden Rites'

describe('ninjaRate', () => {
  test('is not-fetched when the input is undefined', () => {
    expect(ninjaRate(undefined)).toEqual({ missing: 'not-fetched' })
  })

  test("is missing 'no-rates' when core is null", () => {
    expect(ninjaRate(overview(null))).toEqual({ missing: 'no-rates' })
  })

  test('reads exalted per divine when the primary is divine, with the fetchedAt of its input', () => {
    const input = overview(core('divine', { exalted: 351.2, chaos: 10.28 }))
    expect(ninjaRate(input)).toEqual({ rate: 351.2, fetchedAt: FETCHED_AT })
  })

  test('inverts the divine rate when the primary is exalted', () => {
    const rate = ninjaRate(overview(core('exalted', { divine: 0.0025 })))
    expect(rate).toMatchObject({ rate: 400 })
  })

  test('divides the two rates when the primary is a third currency', () => {
    const input = overview(core('chaos', { exalted: 0.05, divine: 0.000125 }))
    expect(ninjaRate(input)).toMatchObject({ rate: 400 })
  })

  test.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'is no-rates when rates.exalted is %s',
    value => {
      const input = overview(core('divine', { exalted: value }))
      expect(ninjaRate(input)).toEqual({ missing: 'no-rates' })
    },
  )

  test('is no-rates for a missing key, an inherited key and an own __proto__ key', () => {
    const inherited = Object.create({ exalted: 1 }) as Record<string, number>
    const proto = JSON.parse('{"__proto__": 1}') as Record<string, number>
    for (const rates of [{ chaos: 1 }, inherited, proto]) {
      expect(ninjaRate(overview(core('divine', rates)))).toEqual({
        missing: 'no-rates',
      })
    }
  })
})

describe('scoutRate', () => {
  const leagues = fetched([scoutLeague(FR)])

  test('is not-fetched when poe2scout was not fetched', () => {
    expect(scoutRate(undefined, FR)).toEqual({ missing: 'not-fetched' })
  })

  test('is league-missing for a null league name and for a name not in the list', () => {
    expect(scoutRate(leagues, null)).toEqual({ missing: 'league-missing' })
    expect(scoutRate(leagues, 'Standard')).toEqual({
      missing: 'league-missing',
    })
  })

  test.each([null, 'chaos'])(
    'is base-not-exalted when baseCurrency is %s',
    baseCurrency => {
      const input = fetched([scoutLeague(FR, { baseCurrency })])
      expect(scoutRate(input, FR)).toEqual({ missing: 'base-not-exalted' })
    },
  )

  test.each([0, Number.NaN])(
    'is no-price when divinePrice is %s',
    divinePrice => {
      const input = fetched([scoutLeague(FR, { divinePrice })])
      expect(scoutRate(input, FR)).toEqual({ missing: 'no-price' })
    },
  )

  test("reads the league's divinePrice with the fetchedAt of its input", () => {
    expect(scoutRate(leagues, FR)).toEqual({
      rate: 292.7,
      fetchedAt: FETCHED_AT,
    })
  })
})

describe('gggLeagueMarkets', () => {
  const other = divExMarket('Standard', 10, 3000)
  const mine = divExMarket(FR, 184, 58751)

  test('is not-fetched, not-published', () => {
    expect(gggLeagueMarkets(undefined, FR)).toEqual({ missing: 'not-fetched' })
    expect(gggLeagueMarkets(notPublished, FR)).toEqual({
      missing: 'not-published',
    })
  })

  test('tells a gap from an absent league on a published hour with no market for the league', () => {
    expect(gggLeagueMarkets(published([other], HOUR + 7200), FR)).toEqual({
      missing: 'gap',
    })
    expect(gggLeagueMarkets(published([other], HOUR + 3600), FR)).toEqual({
      missing: 'league-absent',
    })
  })

  test('uses the markets of the league whatever nextChangeId says, and drops other leagues', () => {
    expect(
      gggLeagueMarkets(published([other, mine], HOUR + 7200), FR),
    ).toMatchObject({ markets: [mine] })
  })
})

describe('gggRate', () => {
  const rateOf = (...markets: ReturnType<typeof market>[]) =>
    gggRate(published(markets), FR)

  test('reads the GGG rate as exalted traded over divines traded on the div/ex market, never a ratio field', () => {
    const wild = divExMarket(FR, 184, 58751)
    wild.sides[0].lowestRatio = 1
    wild.sides[1].highestRatio = 99999
    const result = rateOf(wild)
    expect(result).toMatchObject({
      divinesTraded: 184,
      exaltedTraded: 58751,
      hour: HOUR,
      fetchedAt: FETCHED_AT,
    })
    expect('rate' in result && result.rate).toBeCloseTo(319.3, 1)
  })

  test('gives the same rate for the pair in either order', () => {
    const reversed = market(FR, [EXALTED_PATH, DIVINE_PATH], [58751, 184])
    expect(rateOf(reversed)).toEqual(rateOf(divExMarket(FR, 184, 58751)))
  })

  test('takes one divine traded at 440 as 440, with no minimum', () => {
    expect(rateOf(divExMarket(FR, 1, 440))).toMatchObject({
      rate: 440,
      divinesTraded: 1,
    })
  })

  test('is no-div-ex-market when the league has none, or a side traded 0', () => {
    const other = market(FR, ['Metadata/A', DIVINE_PATH], [5, 5])
    for (const markets of [
      [other],
      [divExMarket(FR, 0, 100)],
      [divExMarket(FR, 100, 0)],
    ]) {
      expect(rateOf(...markets)).toEqual({ missing: 'no-div-ex-market' })
    }
  })

  test("uses only the league's market when another league has a div/ex market too", () => {
    const result = gggRate(
      published([divExMarket('Standard', 1, 9999), divExMarket(FR, 2, 800)]),
      FR,
    )
    expect(result).toMatchObject({ rate: 400 })
  })

  test('passes on a missing hour', () => {
    expect(gggRate(undefined, FR)).toEqual({ missing: 'not-fetched' })
    expect(gggRate(notPublished, FR)).toEqual({ missing: 'not-published' })
  })
})

describe('the three source rates', () => {
  test('every source rate carries the fetchedAt of its input', () => {
    const at = new Date('2026-12-08T11:11:11Z')
    const ninja = ninjaRate({
      data: { core: core('divine', { exalted: 350 }), lines: [] },
      fetchedAt: at,
    })
    const scout = scoutRate({ data: [scoutLeague(FR)], fetchedAt: at }, FR)
    const ggg = gggRate(
      { ...published([divExMarket(FR, 2, 800)]), fetchedAt: at },
      FR,
    )
    for (const result of [ninja, scout, ggg]) {
      expect(result).toMatchObject({ fetchedAt: at })
    }
  })
})

describe('the pinned recordings', () => {
  test('poe2scout items map divine and exalted to the paths the GGG rate reads', async () => {
    const { scoutItems } = await loadPins()
    const pathOf = (apiId: string) =>
      scoutItems.data.find(item => item.apiId === apiId)?.baseItemTypeId
    expect(pathOf('divine')).toBe(DIVINE_PATH)
    expect(pathOf('exalted')).toBe(EXALTED_PATH)
  })
})

describe('divExRates', () => {
  const names = resolveLeague({
    ninja: [{ id: FR, name: FR }],
    scout: [{ name: FR }],
  })
  const ninjaWith = (divEx: number) =>
    overview(core('divine', { exalted: divEx }))
  const scoutWith = (divinePrice: number) =>
    fetched([scoutLeague(FR, { divinePrice })])
  const gggWith = (divEx: number) =>
    published([divExMarket(FR, 100, divEx * 100)])
  const flagged = (result: ReturnType<typeof divExRates>) =>
    result.disagreements.map(({ source }) => source)

  test('picks the reference in MARKET_THRESHOLDS.referenceOrder: poe.ninja, then GGG, then poe2scout', () => {
    const all = divExRates({
      league: names,
      ninjaCurrency: ninjaWith(351.2),
      scoutLeagues: scoutWith(292.7),
      gggHour: gggWith(400),
    })
    expect(all.reference).toMatchObject({ value: 351.2, source: 'poe-ninja' })
    const noNinja = divExRates({
      league: names,
      scoutLeagues: scoutWith(300),
      gggHour: gggWith(400),
    })
    expect(noNinja.reference).toMatchObject({ value: 400, source: 'ggg' })
    expect(noNinja.reference?.fetchedAt).toBe(FETCHED_AT)
    const scoutOnly = divExRates({
      league: names,
      scoutLeagues: scoutWith(300),
    })
    expect(scoutOnly.reference).toMatchObject({ source: 'poe2scout' })
    expect(scoutOnly.disagreements).toEqual([])
  })

  test('has no reference and no disagreements when no source has a rate', () => {
    const none = divExRates({ league: names })
    expect(none.reference).toBeNull()
    expect(none.disagreements).toEqual([])
  })

  test('flags a source more than 25 % from the reference, not one at exactly 25 %', () => {
    const high = divExRates({
      league: names,
      ninjaCurrency: ninjaWith(351.2),
      scoutLeagues: scoutWith(292.7),
      gggHour: gggWith(440),
    })
    expect(high.disagreements).toHaveLength(1)
    expect(high.disagreements[0]).toMatchObject({ source: 'ggg', rate: 440 })
    expect(high.disagreements[0]?.difference).toBeCloseTo(0.2528, 3)

    const exactly = divExRates({
      league: names,
      gggHour: gggWith(400),
      scoutLeagues: scoutWith(300),
    })
    expect(flagged(exactly)).toEqual([])
    const ggg500 = divExRates({
      league: names,
      ninjaCurrency: ninjaWith(400),
      gggHour: gggWith(500),
    })
    expect(flagged(ggg500)).toEqual([])
  })

  test('flags both sides just past 25 %, in referenceOrder, with signed differences', () => {
    const result = divExRates({
      league: names,
      ninjaCurrency: ninjaWith(400),
      gggHour: gggWith(500.04),
      scoutLeagues: scoutWith(299.96),
    })
    expect(flagged(result)).toEqual(['ggg', 'poe2scout'])
    expect(result.disagreements[0]?.difference).toBeGreaterThan(0.25)
    expect(result.disagreements[1]?.difference).toBeLessThan(-0.25)
  })

  test('a league GGG does not trade is league-absent for GGG only', () => {
    const result = divExRates({
      league: names,
      ninjaCurrency: ninjaWith(350),
      scoutLeagues: scoutWith(300),
      gggHour: published([divExMarket('Standard', 10, 3000)]),
    })
    expect(result.bySource.ggg).toEqual({ missing: 'league-absent' })
    expect(result.bySource['poe-ninja']).toMatchObject({ rate: 350 })
    expect(result.bySource.poe2scout).toMatchObject({ rate: 300 })
  })

  test('reads poe2scout and GGG by the league name, not its poe.ninja id', () => {
    const league = resolveLeague({
      ninja: [{ id: 'forbidden-rites', name: FR }],
      scout: [{ name: FR }],
    })
    const result = divExRates({
      league,
      scoutLeagues: scoutWith(300),
      gggHour: gggWith(400),
    })
    expect(result.league).toBe(FR)
    expect(result.bySource.poe2scout).toMatchObject({ rate: 300 })
    expect(result.bySource.ggg).toMatchObject({ rate: 400 })
  })

  test('returns the poe.ninja, poe2scout and GGG rates of the pinned recordings', async () => {
    const pins = await loadPins()
    const result = divExRates({
      league: resolveLeague({
        ninja: pins.ninjaLeagues.data,
        scout: pins.scoutLeagues.data,
      }),
      ninjaCurrency: pins.ninjaCurrency,
      scoutLeagues: pins.scoutLeagues,
      gggHour: pins.gggHour,
    })
    expect(result.bySource['poe-ninja']).toMatchObject({ rate: 351.2 })
    expect(result.bySource.poe2scout).toMatchObject({
      rate: expect.closeTo(292.7, 1) as number,
    })
    expect(result.bySource.ggg).toMatchObject({
      divinesTraded: 184,
      hour: HOUR,
    })
    expect(result.reference?.source).toBe('poe-ninja')
  })
})

describe('currencyRates', () => {
  const names = resolveLeague({ ninja: [{ id: FR, name: FR }] })
  const ratesOf = (input: ReturnType<typeof overview> | undefined) =>
    divExRates({ league: names, ninjaCurrency: input }).currencyRates

  function loaded(
    value: ReturnType<typeof ratesOf>,
  ): Extract<ReturnType<typeof ratesOf>, { rates: unknown }> {
    if ('missing' in value) throw new Error('rates missing')
    return value
  }

  test('currencyRates holds every Currency line by id, with exalted exactly 1', () => {
    const input = overview(core('divine', { exalted: 371.4 }), [
      line('divine', 1),
      line('exalted', 0.002693),
      line('alch', 0.0088),
    ])
    const { rates, skipped, fetchedAt } = loaded(ratesOf(input))
    expect(rates.divine).toBe(371.4)
    expect(rates.exalted).toBe(1)
    expect(rates.alch).toBe(0.0088 * 371.4)
    expect(skipped).toEqual([])
    expect(fetchedAt).toBe(FETCHED_AT)
  })

  test('skips a zero or NaN line and the second and later lines of a repeated id', () => {
    const input = overview(core('divine', { exalted: 371.4 }), [
      line('zero', 0),
      line('nan', Number.NaN),
      line('alch', 0.0088),
      line('alch', 0.01),
      line('alch', 0.02),
    ])
    const { rates, skipped } = loaded(ratesOf(input))
    expect(skipped).toEqual(['zero', 'nan', 'alch', 'alch'])
    expect(rates.alch).toBe(0.0088 * 371.4)
    expect(Object.keys(rates)).toEqual(['alch', 'exalted'])
  })

  test('converts with exalted per primary when the primary is neither divine nor exalted', () => {
    const input = overview(core('chaos', { exalted: 0.05, divine: 0.000125 }), [
      line('alch', 70),
      line('divine', 8000),
    ])
    const { rates } = loaded(ratesOf(input))
    expect(rates.alch).toBeCloseTo(3.5, 10)
    expect(rates.divine).toBeCloseTo(400, 10)
    expect(rates.exalted).toBe(1)
  })

  test('keeps the first usable line of a repeated id when an earlier one is unusable', () => {
    const input = overview(core('divine', { exalted: 371.4 }), [
      line('alch', Number.NaN),
      line('alch', 0.0088),
      line('alch', 0.01),
    ])
    const { rates, skipped } = loaded(ratesOf(input))
    expect(rates.alch).toBe(0.0088 * 371.4)
    expect(skipped).toEqual(['alch', 'alch'])
  })

  test('holds every trade2 listing currency of the pinned Currency overview, exalted exactly 1', async () => {
    const { ninjaCurrency } = await loadPins()
    const { rates } = loaded(ratesOf(ninjaCurrency))
    for (const id of LISTING_CURRENCIES) {
      expect(Number.isFinite(rates[id]) && (rates[id] ?? 0) > 0, id).toBe(true)
    }
    expect(rates.exalted).toBe(1)
    expect(rates.divine).toBeCloseTo(351.2, 6)
  })

  test('keeps a line with the id __proto__ as an own key', () => {
    const input = overview(core('divine', { exalted: 100 }), [
      line('__proto__', 2),
    ])
    const { rates } = loaded(ratesOf(input))
    expect(Object.hasOwn(rates, '__proto__')).toBe(true)
    expect(Object.getPrototypeOf(rates)).toBe(Object.prototype)
  })

  test("currencyRates is missing 'no-rates' when core is null, never {}, and not-fetched when absent", () => {
    expect(ratesOf(overview(null, [line('alch', 1)]))).toEqual({
      missing: 'no-rates',
    })
    expect(ratesOf(undefined)).toEqual({ missing: 'not-fetched' })
  })
})
