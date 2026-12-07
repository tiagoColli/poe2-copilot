import { z } from 'zod'
import { defineEndpoint, defineSource } from './define.ts'

export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export type Poe2scoutLeague = {
  name: string
  shortName: string
  isCurrent: boolean
  divinePrice: number
  chaosDivinePrice: number
  baseCurrency: string | null
}

export type Poe2scoutCategory = { apiId: string; label: string }

export type Poe2scoutCategories = {
  currency: Poe2scoutCategory[]
  unique: Poe2scoutCategory[]
}

export type Poe2scoutItem = {
  itemId: number
  apiId: string | null
  baseItemTypeId: string | null
  text: string
  category: string
  currentPrice: number
}

export type Poe2scoutPricePoint = {
  time: string
  price: number
  quantity: number
}

/** A `null` in `priceLogs` is a gap, never a price. */
export type Poe2scoutCategoryItem = Omit<Poe2scoutItem, 'currentPrice'> & {
  currentPrice: number | null
  currentQuantity: number | null
  priceLogs: (Poe2scoutPricePoint | null)[]
}

export type Poe2scoutCategoryPage = {
  page: number
  pages: number
  total: number
  items: Poe2scoutCategoryItem[]
}

/**
 * Oldest first. The labels are anchored to the request's end: without an
 * hour-aligned `endTime` the same hour gets a different instant per fetch.
 * Prices are in the league's base currency.
 */
export type Poe2scoutHourlyHistory = {
  points: Poe2scoutPricePoint[]
  hasMore: boolean
}

export type Poe2scoutDailyStat = {
  time: string
  open: number
  high: number
  low: number
  close: number
  average: number
  volume: number
}

/** Oldest first; today's stat is partial. */
export type Poe2scoutDailyHistory = {
  days: Poe2scoutDailyStat[]
  hasMore: boolean
  baseCurrency: string | null
}

export type Poe2scoutSnapshot = {
  time: string
  marketCap: number
  volume: number
}

export type Poe2scoutSnapshotHistory = {
  snapshots: Poe2scoutSnapshot[]
  hasMore: boolean
  baseCurrency: string | null
}

type Issue = { message: string; path: (string | number)[] }

function reject(ctx: z.RefinementCtx, issues: Issue[]): never {
  for (const issue of issues) ctx.addIssue({ code: 'custom', ...issue })
  return z.NEVER
}

export const JS_DATE_MAX_EPOCH_S = 8.64e12

const instant = z.iso.datetime({ offset: true })
const epoch = z.int().positive().max(JS_DATE_MAX_EPOCH_S)

function isCalendarDay(value: string): boolean {
  if (!DAY_PATTERN.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
}

const day = z.string().refine(isCalendarDay, 'not a calendar day')

const toInstant = (raw: string) => new Date(raw).toISOString()
const dayToInstant = (raw: string) => `${raw}T00:00:00.000Z`
const epochToInstant = (raw: number) => new Date(raw * 1000).toISOString()

function ascendingIssue(
  times: readonly (string | null)[],
  path: (string | number)[],
  rawIndex: (at: number) => number,
): Issue | undefined {
  let previous = Number.NEGATIVE_INFINITY
  for (const [at, time] of times.entries()) {
    if (time === null) continue
    const value = Date.parse(time)
    if (value < previous) {
      return {
        message: 'times are not in the expected order',
        path: [...path, rawIndex(at)],
      }
    }
    previous = value
  }
  return undefined
}

/** Reverses a newest-first list and checks the result is oldest first. */
function oldestFirst<T>(
  list: readonly T[],
  timeOf: (entry: T) => string | null,
  path: (string | number)[],
  issues: Issue[],
): T[] {
  const reversed = [...list].reverse()
  const issue = ascendingIssue(
    reversed.map(timeOf),
    path,
    at => list.length - 1 - at,
  )
  if (issue) issues.push(issue)
  return reversed
}

/** Checks a list that already comes oldest first. */
function checkOldestFirst<T>(
  list: readonly T[],
  timeOf: (entry: T) => string,
  path: (string | number)[],
  issues: Issue[],
): T[] {
  const issue = ascendingIssue(list.map(timeOf), path, at => at)
  if (issue) issues.push(issue)
  return [...list]
}

const rawLeague = z.object({
  Value: z.string(),
  ShortName: z.string(),
  IsCurrent: z.boolean(),
  DivinePrice: z.number(),
  ChaosDivinePrice: z.number(),
  BaseCurrencyApiId: z.string().nullable(),
})

export const leaguesResponse = z
  .array(rawLeague)
  .min(1)
  .transform((raw): Poe2scoutLeague[] =>
    raw.map(league => ({
      name: league.Value,
      shortName: league.ShortName,
      isCurrent: league.IsCurrent,
      divinePrice: league.DivinePrice,
      chaosDivinePrice: league.ChaosDivinePrice,
      baseCurrency: league.BaseCurrencyApiId,
    })),
  )

const rawCategory = z.object({ ApiId: z.string(), Label: z.string() })
const toCategory = (raw: z.output<typeof rawCategory>): Poe2scoutCategory => ({
  apiId: raw.ApiId,
  label: raw.Label,
})

export const categoriesResponse = z
  .object({
    CurrencyCategories: z.array(rawCategory),
    UniqueCategories: z.array(rawCategory),
  })
  .transform((raw): Poe2scoutCategories => ({
    currency: raw.CurrencyCategories.map(toCategory),
    unique: raw.UniqueCategories.map(toCategory),
  }))

const rawItemIdentity = {
  ItemId: z.int(),
  ApiId: z.string().nullable(),
  BaseItemTypeId: z.string().nullable(),
  Text: z.string(),
  CategoryApiId: z.string(),
}

type RawIdentity = {
  ItemId: number
  ApiId: string | null
  BaseItemTypeId: string | null
  Text: string
  CategoryApiId: string
}

const identityOf = (raw: RawIdentity) => ({
  itemId: raw.ItemId,
  apiId: raw.ApiId,
  baseItemTypeId: raw.BaseItemTypeId,
  text: raw.Text,
  category: raw.CategoryApiId,
})

export const itemsResponse = z
  .array(z.object({ ...rawItemIdentity, CurrentPrice: z.number() }))
  .transform((raw): Poe2scoutItem[] =>
    raw.map(item => ({
      ...identityOf(item),
      currentPrice: item.CurrentPrice,
    })),
  )

const rawPricePoint = z.object({
  Price: z.number(),
  Time: instant,
  Quantity: z.int(),
})

const toPricePoint = (
  raw: z.output<typeof rawPricePoint>,
): Poe2scoutPricePoint => ({
  time: toInstant(raw.Time),
  price: raw.Price,
  quantity: raw.Quantity,
})

const timeOfPoint = (point: Poe2scoutPricePoint | null) => point?.time ?? null

export const categoryPageResponse = z
  .object({
    CurrentPage: z.int(),
    Pages: z.int(),
    Total: z.int(),
    Items: z.array(
      z.object({
        ...rawItemIdentity,
        CurrentPrice: z.number().nullable(),
        CurrentQuantity: z.int().nullable(),
        PriceLogs: z.array(rawPricePoint.nullable()),
      }),
    ),
  })
  .transform((raw, ctx): Poe2scoutCategoryPage => {
    const issues: Issue[] = []
    const items = raw.Items.map((item, at): Poe2scoutCategoryItem => {
      const logs = item.PriceLogs.map(log => (log ? toPricePoint(log) : null))
      return {
        ...identityOf(item),
        currentPrice: item.CurrentPrice,
        currentQuantity: item.CurrentQuantity,
        priceLogs: oldestFirst(
          logs,
          timeOfPoint,
          ['Items', at, 'PriceLogs'],
          issues,
        ),
      }
    })
    if (issues.length > 0) return reject(ctx, issues)
    return { page: raw.CurrentPage, pages: raw.Pages, total: raw.Total, items }
  })

export const hourlyHistoryResponse = z
  .object({ PriceHistory: z.array(rawPricePoint), HasMore: z.boolean() })
  .transform((raw, ctx): Poe2scoutHourlyHistory => {
    const issues: Issue[] = []
    const points = oldestFirst(
      raw.PriceHistory.map(toPricePoint),
      point => point.time,
      ['PriceHistory'],
      issues,
    )
    if (issues.length > 0) return reject(ctx, issues)
    return { points, hasMore: raw.HasMore }
  })

export const dailyHistoryResponse = z
  .object({
    DailyStats: z.array(
      z.object({
        Time: day,
        Open: z.number(),
        High: z.number(),
        Low: z.number(),
        Close: z.number(),
        Average: z.number(),
        Volume: z.int(),
      }),
    ),
    HasMore: z.boolean(),
    BaseCurrencyApiId: z.string().nullable(),
  })
  .transform((raw, ctx): Poe2scoutDailyHistory => {
    const issues: Issue[] = []
    const days = checkOldestFirst(
      raw.DailyStats.map((stat): Poe2scoutDailyStat => ({
        time: dayToInstant(stat.Time),
        open: stat.Open,
        high: stat.High,
        low: stat.Low,
        close: stat.Close,
        average: stat.Average,
        volume: stat.Volume,
      })),
      stat => stat.time,
      ['DailyStats'],
      issues,
    )
    if (issues.length > 0) return reject(ctx, issues)
    return {
      days,
      hasMore: raw.HasMore,
      baseCurrency: raw.BaseCurrencyApiId,
    }
  })

export const snapshotHistoryResponse = z
  .object({
    Data: z.array(
      z.object({ Epoch: epoch, MarketCap: z.number(), Volume: z.number() }),
    ),
    Meta: z.object({ HasMore: z.boolean() }),
    BaseCurrencyApiId: z.string().nullable(),
  })
  .transform((raw, ctx): Poe2scoutSnapshotHistory => {
    const issues: Issue[] = []
    const snapshots = oldestFirst(
      raw.Data.map((snapshot): Poe2scoutSnapshot => ({
        time: epochToInstant(snapshot.Epoch),
        marketCap: snapshot.MarketCap,
        volume: snapshot.Volume,
      })),
      snapshot => snapshot.time,
      ['Data'],
      issues,
    )
    if (issues.length > 0) return reject(ctx, issues)
    return {
      snapshots,
      hasMore: raw.Meta.HasMore,
      baseCurrency: raw.BaseCurrencyApiId,
    }
  })

const ORIGIN = 'https://api.poe2scout.com'
const LEAGUES = `${ORIGIN}/poe2/Leagues`
const PER_PAGE = 200

const leaguePath = (league: string) =>
  `${LEAGUES}/${encodeURIComponent(league)}`

const query = (values: Record<string, string | undefined>) =>
  Object.entries(values)
    .flatMap(([key, value]) =>
      value === undefined ? [] : [`${key}=${encodeURIComponent(value)}`],
    )
    .join('&')

const leagueParam = z
  .string()
  .min(1)
  .refine(value => value !== '.' && value !== '..', 'not a league name')
const itemId = z.int().positive()

export const poe2scout = defineSource({
  name: 'poe2scout',
  origin: ORIGIN,
  rateLimit: { rules: [{ hits: 1, periodS: 2, restrictS: 0 }] },
  cacheTtlMs: 300_000,
  endpoints: {
    leagues: defineEndpoint({
      params: z.object({}),
      url: () => LEAGUES,
      response: leaguesResponse,
    }),
    categories: defineEndpoint({
      params: z.object({ league: leagueParam }),
      url: ({ league }) => `${leaguePath(league)}/Items/Categories`,
      response: categoriesResponse,
    }),
    items: defineEndpoint({
      params: z.object({ league: leagueParam }),
      url: ({ league }) => `${leaguePath(league)}/Items`,
      response: itemsResponse,
    }),
    'currencies-by-category': defineEndpoint({
      params: z.object({
        league: leagueParam,
        category: z.string().min(1),
        page: z.int().positive().default(1),
      }),
      url: ({ league, category, page }) =>
        `${leaguePath(league)}/Currencies/ByCategory?${query({ category, perPage: String(PER_PAGE), page: String(page) })}`,
      response: categoryPageResponse,
    }),
    'hourly-history': defineEndpoint({
      params: z.object({
        league: leagueParam,
        itemId,
        count: z.int().positive().max(1000),
        endTime: z.iso.datetime().optional(),
      }),
      url: ({ league, itemId, count, endTime }) =>
        `${leaguePath(league)}/Items/${String(itemId)}/History?${query({ logCount: String(count), endTime })}`,
      response: hourlyHistoryResponse,
    }),
    'daily-history': defineEndpoint({
      params: z.object({
        league: leagueParam,
        itemId,
        count: z.int().positive().max(400),
        endDate: day.optional(),
      }),
      url: ({ league, itemId, count, endDate }) =>
        `${leaguePath(league)}/Items/${String(itemId)}/DailyStatsHistory?${query({ dayCount: String(count), endDate })}`,
      response: dailyHistoryResponse,
    }),
    'snapshot-history': defineEndpoint({
      params: z.object({
        league: leagueParam,
        count: z.int().positive().max(1000),
        endEpoch: epoch.optional(),
      }),
      url: ({ league, count, endEpoch }) =>
        `${leaguePath(league)}/SnapshotHistory?${query({ limit: String(count), endEpoch: endEpoch === undefined ? undefined : String(endEpoch) })}`,
      response: snapshotHistoryResponse,
    }),
  },
})
