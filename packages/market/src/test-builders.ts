import type {
  ExchangeLine,
  ExchangeOverview,
  GggExchangeMarket,
  GggExchangeResult,
  OverviewCore,
  UniqueLine,
  UniqueOverview,
  Poe2scoutLeague,
} from '@poe2/sources'
import { DIVINE_PATH, EXALTED_PATH, type PublishedHour } from './rates.ts'
import type { Fetched } from './types.ts'

export const FETCHED_AT = new Date('2026-12-08T12:00:00Z')
export const HOUR = 1796673600

export function fetched<T>(data: T, fetchedAt = FETCHED_AT): Fetched<T> {
  return { data, fetchedAt }
}

export function core(
  primary: string,
  rates: Record<string, number>,
): OverviewCore {
  return { primary, rates }
}

export function line(
  id: string,
  primaryValue: number,
  volumePrimaryValue = 0,
): ExchangeLine {
  return {
    id,
    name: id,
    category: 'Vaal',
    primaryValue,
    volumePrimaryValue,
    maxVolumeCurrency: 'divine',
    maxVolumeRate: 1,
    sparkline: { totalChange: 0, data: [] },
  }
}

export function overview(
  overviewCore: OverviewCore | null,
  lines: ExchangeLine[] = [],
): Fetched<ExchangeOverview> {
  return fetched({ core: overviewCore, lines })
}

export function scoutLeague(
  name: string,
  overrides: Partial<Poe2scoutLeague> = {},
): Poe2scoutLeague {
  return {
    name,
    shortName: name,
    isCurrent: true,
    divinePrice: 292.7,
    chaosDivinePrice: 10.6,
    baseCurrency: 'exalted',
    ...overrides,
  }
}

/** A market with `[firstItem, secondItem]` and the amount traded of each. */
export function market(
  league: string,
  [first, second]: [string, string],
  [firstTraded, secondTraded]: [number, number],
): GggExchangeMarket {
  const side = (item: string, volumeTraded: number) => ({
    item,
    volumeTraded,
    lowestStock: 0,
    highestStock: 0,
    lowestRatio: 1,
    highestRatio: 1,
  })
  return {
    league,
    pair: [first, second],
    sides: [side(first, firstTraded), side(second, secondTraded)],
  }
}

export function divExMarket(
  league: string,
  divines: number,
  exalted: number,
): GggExchangeMarket {
  return market(league, [DIVINE_PATH, EXALTED_PATH], [divines, exalted])
}

export function published(
  markets: GggExchangeMarket[],
  nextChangeId = HOUR + 3600,
): PublishedHour {
  return {
    status: 'published',
    hour: HOUR,
    nextChangeId,
    markets,
    fetchedAt: FETCHED_AT,
    cache: 'miss',
  }
}

export const notPublished: GggExchangeResult = {
  status: 'not-published',
  hour: HOUR,
  retryAt: new Date('2026-12-08T13:00:00Z'),
}

export function uniqueLine(
  id: number,
  primaryValue: number,
  listingCount: number,
): UniqueLine {
  return {
    id,
    name: `unique-${String(id)}`,
    primaryValue,
    listingCount,
    sparkline: { totalChange: 0, data: [] },
  }
}

export function uniqueOverview(
  overviewCore: OverviewCore | null,
  lines: UniqueLine[],
): Fetched<UniqueOverview> {
  return fetched({ core: overviewCore, lines })
}
