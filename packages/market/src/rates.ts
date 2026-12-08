import type {
  ExchangeOverview,
  GggExchangeMarket,
  GggExchangeResult,
  Poe2scoutLeague,
} from '@poe2/sources'
import type { CurrencyRates } from '@poe2/core'
import type { LeagueNames } from './league.ts'
import { divExOf, perPrimary } from './ninja-core.ts'
import { MARKET_THRESHOLDS } from './thresholds.ts'
import type { Fetched, RateSource, RateUsed } from './types.ts'

export const DIVINE_PATH = 'Metadata/Items/Currency/CurrencyModValues'
export const EXALTED_PATH = 'Metadata/Items/Currency/CurrencyAddModToRare'

type Rate = { rate: number; fetchedAt: Date }

export type PublishedHour = Extract<GggExchangeResult, { status: 'published' }>

export type GggRate =
  | {
      rate: number
      fetchedAt: Date
      hour: number
      divinesTraded: number
      exaltedTraded: number
    }
  | {
      missing:
        | 'not-fetched'
        | 'not-published'
        | 'gap'
        | 'league-absent'
        | 'no-div-ex-market'
    }

export function ninjaRate(
  input: Fetched<ExchangeOverview> | undefined,
): Rate | { missing: 'not-fetched' | 'no-rates' } {
  if (input === undefined) return { missing: 'not-fetched' }
  const rate = input.data.core === null ? undefined : divExOf(input.data.core)
  return rate === undefined
    ? { missing: 'no-rates' }
    : { rate, fetchedAt: input.fetchedAt }
}

export function scoutRate(
  input: Fetched<readonly Poe2scoutLeague[]> | undefined,
  leagueName: string | null,
):
  | Rate
  | {
      missing:
        'not-fetched' | 'league-missing' | 'base-not-exalted' | 'no-price'
    } {
  if (input === undefined) return { missing: 'not-fetched' }
  const league = input.data.find(each => each.name === leagueName)
  if (league === undefined) return { missing: 'league-missing' }
  if (league.baseCurrency !== 'exalted') return { missing: 'base-not-exalted' }
  const price = league.divinePrice
  return Number.isFinite(price) && price > 0
    ? { rate: price, fetchedAt: input.fetchedAt }
    : { missing: 'no-price' }
}

/**
 * The league's markets in an hour. An hour with markets is data, whatever
 * `nextChangeId` says; with none, a `nextChangeId` beyond the next hour
 * means GGG skipped hours (`gap`), otherwise the league was not traded.
 */
export function gggLeagueMarkets(
  hour: GggExchangeResult | undefined,
  league: string,
):
  | { hour: PublishedHour; markets: GggExchangeMarket[] }
  | { missing: 'not-fetched' | 'not-published' | 'gap' | 'league-absent' } {
  if (hour === undefined) return { missing: 'not-fetched' }
  if (hour.status === 'not-published') return { missing: 'not-published' }
  const markets = hour.markets.filter(market => market.league === league)
  if (markets.length > 0) return { hour, markets }
  return {
    missing: hour.nextChangeId === hour.hour + 3600 ? 'league-absent' : 'gap',
  }
}

function tradedOf(market: GggExchangeMarket, path: string): number {
  return market.sides.find(side => side.item === path)?.volumeTraded ?? 0
}

function isDivEx({ pair }: GggExchangeMarket): boolean {
  return pair.includes(DIVINE_PATH) && pair.includes(EXALTED_PATH)
}

/** Exalted traded over divines traded in the hour: GGG's ratio fields are not read. */
export function gggRate(
  hour: GggExchangeResult | undefined,
  league: string,
): GggRate {
  const found = gggLeagueMarkets(hour, league)
  if ('missing' in found) return found
  const divEx = found.markets.find(isDivEx)
  const divinesTraded = divEx === undefined ? 0 : tradedOf(divEx, DIVINE_PATH)
  const exaltedTraded = divEx === undefined ? 0 : tradedOf(divEx, EXALTED_PATH)
  if (divinesTraded <= 0 || exaltedTraded <= 0) {
    return { missing: 'no-div-ex-market' }
  }
  return {
    rate: exaltedTraded / divinesTraded,
    fetchedAt: found.hour.fetchedAt,
    hour: found.hour.hour,
    divinesTraded,
    exaltedTraded,
  }
}

type NinjaRate = Rate | { missing: 'not-fetched' | 'no-rates' }
type ScoutRate = ReturnType<typeof scoutRate>

export type DivExRates = {
  league: string
  bySource: { 'poe-ninja': NinjaRate; poe2scout: ScoutRate; ggg: GggRate }
  /** The first source in `referenceOrder` with a rate; `fetchedAt` is the fetch time, not the market time, and may be stale. */
  reference: RateUsed | null
  /** Sources further from the reference than `MARKET_THRESHOLDS.disagreement`; `difference` is signed. */
  disagreements: { source: RateSource; rate: number; difference: number }[]
  currencyRates:
    | { rates: CurrencyRates; fetchedAt: Date; skipped: string[] }
    | { missing: 'not-fetched' | 'no-rates' }
}

function referenceOf(bySource: DivExRates['bySource']): RateUsed | null {
  for (const source of MARKET_THRESHOLDS.referenceOrder) {
    const found = bySource[source]
    if ('rate' in found) {
      return { value: found.rate, source, fetchedAt: found.fetchedAt }
    }
  }
  return null
}

function disagreementsOf(
  bySource: DivExRates['bySource'],
  reference: RateUsed | null,
): DivExRates['disagreements'] {
  if (reference === null) return []
  return MARKET_THRESHOLDS.referenceOrder.flatMap(source => {
    const found = bySource[source]
    if (source === reference.source || !('rate' in found)) return []
    const difference = (found.rate - reference.value) / reference.value
    return Math.abs(difference) > MARKET_THRESHOLDS.disagreement
      ? [{ source, rate: found.rate, difference }]
      : []
  })
}

/** Every Currency line in exalted (`primaryValue` times exalted per primary), `exalted` exactly 1; a repeated id keeps its first usable line. */
function currencyRatesOf(
  input: Fetched<ExchangeOverview> | undefined,
): DivExRates['currencyRates'] {
  if (input === undefined) return { missing: 'not-fetched' }
  const { core } = input.data
  const exaltedPerPrimary =
    core === null ? undefined : perPrimary(core, 'exalted')
  if (exaltedPerPrimary === undefined) return { missing: 'no-rates' }
  const seen = new Set<string>()
  const skipped: string[] = []
  const entries: [string, number][] = []
  for (const { id, primaryValue } of input.data.lines) {
    const value = primaryValue * exaltedPerPrimary
    if (seen.has(id) || !Number.isFinite(value) || value <= 0) {
      skipped.push(id)
    } else {
      entries.push([id, value])
      seen.add(id)
    }
  }
  return {
    rates: Object.fromEntries([...entries, ['exalted', 1]]),
    fetchedAt: input.fetchedAt,
    skipped,
  }
}

export function divExRates(input: {
  league: LeagueNames
  ninjaCurrency?: Fetched<ExchangeOverview> | undefined
  scoutLeagues?: Fetched<readonly Poe2scoutLeague[]> | undefined
  gggHour?: GggExchangeResult | undefined
}): DivExRates {
  const { league, ninjaCurrency, scoutLeagues, gggHour } = input
  const bySource = {
    'poe-ninja': ninjaRate(ninjaCurrency),
    poe2scout: scoutRate(scoutLeagues, league.names.poe2scout),
    ggg: gggRate(gggHour, league.names.ggg),
  }
  const reference = referenceOf(bySource)
  return {
    league: league.league.name,
    bySource,
    reference,
    disagreements: disagreementsOf(bySource, reference),
    currencyRates: currencyRatesOf(ninjaCurrency),
  }
}
