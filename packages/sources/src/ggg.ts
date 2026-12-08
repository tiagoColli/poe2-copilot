import type { CachedResponse } from '@poe2/core'
import { z } from 'zod'
import { defineEndpoint, defineSource } from './define.ts'
import { SourceResponseError } from './errors.ts'
import type { Sources } from './sources.ts'

const ORIGIN = 'https://web.poecdn.com'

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

/** `not-published`: the hour has no digest yet; the caller may ask the hour before. */
export type GggExchangeResult =
  | {
      status: 'published'
      hour: number
      nextChangeId: number
      markets: GggExchangeMarket[]
      fetchedAt: Date
      cache: CachedResponse['cache']
    }
  | { status: 'not-published'; hour: number; retryAt: Date }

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

const HOUR_MS = 3_600_000
const PUBLISH_GRACE_MS = 60_000

/** The id (Unix seconds) of the hour `now` falls in. */
export function currentHour(now: Date): number {
  return Math.floor(now.getTime() / HOUR_MS) * 3600
}

/** The last hour that has ended, one minute late so its digest is published: never the current hour. */
export function lastCompleteHour(now: Date): number {
  return currentHour(new Date(now.getTime() - PUBLISH_GRACE_MS)) - 3600
}

function notPublishedBody(hour: number) {
  return z.object({
    next_change_id: z.literal(hour),
    markets: z.array(z.unknown()).length(0),
  })
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

/** True only for GGG's own "this hour is not published yet" 404 for `hour`. */
export function isNotPublished(error: unknown, hour: number): boolean {
  if (!(error instanceof SourceResponseError)) return false
  if (error.source !== 'ggg' || error.endpoint !== 'currency-exchange') {
    return false
  }
  if (error.status !== 404 || error.body === undefined) return false
  return notPublishedBody(hour).safeParse(parsedJson(error.body)).success
}

const hourId = z.int().positive().multipleOf(3600)

export const ggg = defineSource({
  name: 'ggg',
  origin: ORIGIN,
  rateLimit: { rules: [{ hits: 1, periodS: 5, restrictS: 0 }] },
  cacheTtlMs: HOUR_MS,
  endpoints: {
    'currency-exchange': defineEndpoint({
      params: z.object({ hour: hourId }),
      url: ({ hour }) => `${ORIGIN}/api/currency-exchange/poe2/${String(hour)}`,
      response: exchangeHourResponse,
    }),
  },
})

const NOT_PUBLISHED_RETRY_MS = 60_000

const notPublished = new WeakMap<object, Map<number, number>>()

type ExchangeParams = { hour: number; leagues: readonly string[] }

function checkedParams(params: ExchangeParams, nowMs: number) {
  return z
    .object({ hour: hourId, leagues: z.array(z.string().min(1)).min(1) })
    .refine(({ hour }) => hour <= currentHour(new Date(nowMs)), {
      path: ['hour'],
      error: 'the hour has not started yet',
    })
    .parse(params)
}

function rememberedRetry(
  sources: object,
  hour: number,
  nowMs: number,
): number | undefined {
  const byHour = notPublished.get(sources)
  const retryAt = byHour?.get(hour)
  if (byHour === undefined || retryAt === undefined) return undefined
  if (nowMs < retryAt) return retryAt
  byHour.delete(hour)
  return undefined
}

function remember(sources: object, hour: number, retryAt: number): void {
  const byHour = notPublished.get(sources) ?? new Map<number, number>()
  byHour.set(hour, retryAt)
  notPublished.set(sources, byHour)
}

function notPublishedResult(hour: number, retryAt: number): GggExchangeResult {
  return { status: 'not-published', hour, retryAt: new Date(retryAt) }
}

/**
 * Reads one hour's markets for `leagues`. An hour GGG has not published yet
 * is `not-published`, and a call made after that answer does not ask it
 * again for a minute on these `sources`. Calls already in flight each send
 * their own request.
 */
export async function fetchExchangeHour(
  sources: Pick<Sources<'ggg'>, 'fetch'>,
  params: ExchangeParams,
  { now = Date.now }: { now?: () => number } = {},
): Promise<GggExchangeResult> {
  const { hour, leagues } = checkedParams(params, now())
  const retryAt = rememberedRetry(sources, hour, now())
  if (retryAt !== undefined) return notPublishedResult(hour, retryAt)
  let result
  try {
    result = await sources.fetch(ggg, 'currency-exchange', { hour })
  } catch (error) {
    if (!isNotPublished(error, hour)) throw error
    const at = now() + NOT_PUBLISHED_RETRY_MS
    remember(sources, hour, at)
    return notPublishedResult(hour, at)
  }
  const wanted = new Set(leagues)
  return {
    status: 'published',
    hour,
    nextChangeId: result.data.nextChangeId,
    markets: result.data.markets.filter(market => wanted.has(market.league)),
    fetchedAt: result.fetchedAt,
    cache: result.cache,
  }
}
