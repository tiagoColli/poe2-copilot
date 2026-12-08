import { z } from 'zod'

export type GggExchangeSide = {
  item: string
  volumeTraded: number
  lowestStock: number
  highestStock: number
  /** Whole amount of this side in the lowest ratio, read as first item over second item of the pair. "Lowest" can be the higher price of the item you ask about. */
  lowestRatio: number
  highestRatio: number
}

export type GggExchangeMarket = {
  league: string
  pair: [string, string]
  /** In `pair` order. */
  sides: [GggExchangeSide, GggExchangeSide]
}

export type GggExchangeHour = {
  nextChangeId: number
  markets: GggExchangeMarket[]
}

const perSide = z.record(z.string(), z.int().nonnegative())

const PER_SIDE_FIELDS = [
  'volume_traded',
  'lowest_stock',
  'highest_stock',
  'lowest_ratio',
  'highest_ratio',
] as const

const rawMarket = z.object({
  league: z.string(),
  market_pair: z.tuple([z.string(), z.string()]),
  volume_traded: perSide,
  lowest_stock: perSide,
  highest_stock: perSide,
  lowest_ratio: perSide,
  highest_ratio: perSide,
})

type RawMarket = z.output<typeof rawMarket>

function holdsExactly(values: Record<string, number>, pair: string[]): boolean {
  const keys = Object.keys(values)
  return keys.length === 2 && pair.every(item => Object.hasOwn(values, item))
}

function marketProblems(market: RawMarket): (string | number)[][] {
  const pair = market.market_pair
  if (pair[0] === pair[1]) return [['market_pair']]
  return PER_SIDE_FIELDS.filter(
    field => !holdsExactly(market[field], pair),
  ).map(field => [field])
}

function side(market: RawMarket, item: string): GggExchangeSide {
  const of = (field: (typeof PER_SIDE_FIELDS)[number]) =>
    market[field][item] ?? 0
  return {
    item,
    volumeTraded: of('volume_traded'),
    lowestStock: of('lowest_stock'),
    highestStock: of('highest_stock'),
    lowestRatio: of('lowest_ratio'),
    highestRatio: of('highest_ratio'),
  }
}

function typedMarket(market: RawMarket): GggExchangeMarket {
  const [first, second] = market.market_pair
  return {
    league: market.league,
    pair: [first, second],
    sides: [side(market, first), side(market, second)],
  }
}

export const exchangeHourResponse = z
  .object({ next_change_id: z.int(), markets: z.array(rawMarket) })
  .transform((raw, ctx): GggExchangeHour => {
    const issues = raw.markets.flatMap((market, at) =>
      marketProblems(market).map(path => ({
        path: ['markets', at, ...path],
        message:
          path[0] === 'market_pair'
            ? 'the pair names the same item twice'
            : 'expected exactly the two items of market_pair',
      })),
    )
    if (issues.length > 0) {
      for (const issue of issues) ctx.addIssue({ code: 'custom', ...issue })
      return z.NEVER
    }
    return {
      nextChangeId: raw.next_change_id,
      markets: raw.markets.map(typedMarket),
    }
  })
