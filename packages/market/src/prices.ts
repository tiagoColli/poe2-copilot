import type { EstimateConfidence } from '@poe2/core'
import type {
  ExchangeLine,
  GggExchangeMarket,
  GggExchangeResult,
  ExchangeOverview,
  ExchangeType,
  OverviewCore,
  UniqueLine,
  UniqueOverview,
  UniqueType,
} from '@poe2/sources'
import { confidenceOf, type ConfidenceBasis } from './confidence.ts'
import { divExOf, perPrimary } from './ninja-core.ts'
import { DIVINE_PATH, EXALTED_PATH, gggLeagueMarkets } from './rates.ts'
import type { Fetched, RateUsed } from './types.ts'

export type MarketPrice = {
  /** Price of one unit, in exalted. Never rounded. */
  exalted: number
  /** The div/ex rate the price was converted with, or `null` when none was needed or known. */
  rate: RateUsed | null
  confidence: EstimateConfidence
  basis: ConfidenceBasis
  basisValue: number
}

export type UnpricedReason = 'no-price' | 'no-divine-or-exalted-market'

/** Every input item is in `prices` or `unpriced`, never dropped. */
export type Priced<P, M extends string = 'no-rates'> =
  | {
      rate: RateUsed | null
      prices: P[]
      unpriced: { id: string | number; reason: UnpricedReason }[]
    }
  | { missing: M }

export type NinjaExchangePrice = MarketPrice & {
  id: string
  name: string
  category: string
  type: ExchangeType
  primary: string
  primaryValue: number
}

export type NinjaUniquePrice = MarketPrice & {
  id: number
  name: string
  type: UniqueType
  primary: string
  primaryValue: number
  listingCount: number
}

type Conversion = { core: OverviewCore; factor: number; rate: RateUsed | null }

/** An overview is converted with its own core: two overviews of one fetch can differ. */
function conversionOf(
  input: Fetched<{ core: OverviewCore | null }>,
): Conversion | undefined {
  const { core } = input.data
  const factor = core === null ? undefined : perPrimary(core, 'exalted')
  if (core === null || factor === undefined) return undefined
  const divEx = core.primary === 'exalted' ? undefined : divExOf(core)
  const rate: RateUsed | null =
    divEx === undefined
      ? null
      : { value: divEx, source: 'poe-ninja', fetchedAt: input.fetchedAt }
  return { core, factor, rate }
}

function isPrice(value: number): boolean {
  return Number.isFinite(value) && value > 0
}

function partition<L extends { id: string | number }, P>(
  lines: readonly L[],
  rate: RateUsed | null,
  build: (line: L) => P | undefined,
): Priced<P> {
  const prices: P[] = []
  const unpriced: { id: string | number; reason: 'no-price' }[] = []
  for (const line of lines) {
    const price = build(line)
    if (price === undefined) unpriced.push({ id: line.id, reason: 'no-price' })
    else prices.push(price)
  }
  return { rate, prices, unpriced }
}

function exchangePrice(
  line: ExchangeLine,
  type: ExchangeType,
  { core, factor, rate }: Conversion,
): NinjaExchangePrice | undefined {
  const exalted = line.primaryValue * factor
  if (!isPrice(exalted)) return undefined
  const basisValue = line.volumePrimaryValue * factor
  return {
    id: line.id,
    name: line.name,
    category: line.category,
    type,
    primary: core.primary,
    primaryValue: line.primaryValue,
    exalted,
    rate,
    basis: 'value-traded-ex',
    basisValue,
    confidence: confidenceOf('value-traded-ex', basisValue),
  }
}

function uniquePrice(
  line: UniqueLine,
  type: UniqueType,
  { core, factor, rate }: Conversion,
): NinjaUniquePrice | undefined {
  const exalted = line.primaryValue * factor
  if (!isPrice(exalted)) return undefined
  return {
    id: line.id,
    name: line.name,
    type,
    primary: core.primary,
    primaryValue: line.primaryValue,
    listingCount: line.listingCount,
    exalted,
    rate,
    basis: 'listings',
    basisValue: line.listingCount,
    confidence: confidenceOf('listings', line.listingCount, {
      units: line.listingCount,
    }),
  }
}

export function ninjaExchangePrices(
  overview: Fetched<ExchangeOverview>,
  type: ExchangeType,
): Priced<NinjaExchangePrice> {
  const conversion = conversionOf(overview)
  if (conversion === undefined) return { missing: 'no-rates' }
  return partition(overview.data.lines, conversion.rate, line =>
    exchangePrice(line, type, conversion),
  )
}

export function ninjaUniquePrices(
  overview: Fetched<UniqueOverview>,
  type: UniqueType,
): Priced<NinjaUniquePrice> {
  const conversion = conversionOf(overview)
  if (conversion === undefined) return { missing: 'no-rates' }
  return partition(overview.data.lines, conversion.rate, line =>
    uniquePrice(line, type, conversion),
  )
}

export type GggPrice = MarketPrice & {
  path: string
  /** Which market the price comes from: against divine, or against exalted. */
  market: 'divine' | 'exalted'
  unitsTraded: number
}

type Against = { units: number; paid: number }

function sideOf(market: GggExchangeMarket, item: string): number {
  return market.sides.find(side => side.item === item)?.volumeTraded ?? 0
}

/** What `item` traded for against `unit` in the hour, when both sides traded. */
function againstOf(
  markets: readonly GggExchangeMarket[],
  item: string,
  unit: string,
): Against | undefined {
  const found = markets.find(
    ({ pair }) => pair.includes(item) && pair.includes(unit),
  )
  if (found === undefined) return undefined
  const units = sideOf(found, item)
  const paid = sideOf(found, unit)
  return units > 0 && paid > 0 ? { units, paid } : undefined
}

function gggPrice(
  path: string,
  markets: readonly GggExchangeMarket[],
  rate: RateUsed,
): GggPrice | undefined {
  const divine =
    path === DIVINE_PATH ? undefined : againstOf(markets, path, DIVINE_PATH)
  const exalted = againstOf(markets, path, EXALTED_PATH)
  const [market, against, factor] =
    divine === undefined
      ? (['exalted', exalted, 1] as const)
      : (['divine', divine, rate.value] as const)
  if (against === undefined) return undefined
  const basisValue = against.paid * factor
  return {
    path,
    market,
    unitsTraded: against.units,
    exalted: basisValue / against.units,
    rate: market === 'divine' ? rate : null,
    basis: 'exalted-value-hour',
    basisValue,
    confidence: confidenceOf('exalted-value-hour', basisValue, {
      units: against.units,
    }),
  }
}

/**
 * Prices every item the league traded in the hour, except exalted (the
 * unit), from its market against divine times `rate` when it has one, else
 * from its market against exalted. The divine item is priced from its own
 * div/ex market: GGG's rate for the hour, not `rate`.
 */
export function gggPrices(
  hour: GggExchangeResult | undefined,
  league: string,
  rate: RateUsed,
): Priced<GggPrice, 'not-fetched' | 'not-published' | 'gap' | 'league-absent'> {
  if (!Number.isFinite(rate.value) || rate.value <= 0) {
    throw new RangeError(`rate is invalid: ${String(rate.value)}`)
  }
  const found = gggLeagueMarkets(hour, league)
  if ('missing' in found) return found
  const paths = new Set(found.markets.flatMap(({ pair }) => pair))
  paths.delete(EXALTED_PATH)
  const prices: GggPrice[] = []
  const unpriced: { id: string; reason: 'no-divine-or-exalted-market' }[] = []
  for (const path of paths) {
    const price = gggPrice(path, found.markets, rate)
    if (price === undefined) {
      unpriced.push({ id: path, reason: 'no-divine-or-exalted-market' })
    } else {
      prices.push(price)
    }
  }
  return { rate, prices, unpriced }
}
