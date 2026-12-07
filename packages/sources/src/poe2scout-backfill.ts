import { z } from 'zod'
import { defineEndpoint, defineSource } from './define.ts'
import { DAY_PATTERN } from './poe2scout.ts'

const ORIGIN = 'https://api.poe2scout.com'
const LEAGUES = `${ORIGIN}/poe2/Leagues`

const league = z.string().min(1)
export { DAY_PATTERN }
const day = z.string().regex(DAY_PATTERN)

export const DAILY_HISTORY_DAYS = 400

export const poe2scoutBackfill = defineSource({
  name: 'poe2scout',
  origin: ORIGIN,
  rateLimit: {
    rules: [{ hits: 1, periodS: 2, restrictS: 0 }],
    maxWaitMs: 900_000,
  },
  cacheTtlMs: 0,
  endpoints: {
    leagues: defineEndpoint({
      params: z.object({}),
      url: () => LEAGUES,
      response: z.array(z.object({ Value: z.string() })),
    }),
    items: defineEndpoint({
      params: z.object({ league }),
      url: params => `${LEAGUES}/${encodeURIComponent(params.league)}/Items`,
      response: z.array(
        z.object({ ItemId: z.number().int(), CategoryApiId: z.string() }),
      ),
    }),
    'daily-history': defineEndpoint({
      params: z.object({
        league,
        itemId: z.number().int().positive(),
        endDate: day.optional(),
      }),
      url: ({ league, itemId, endDate }) =>
        `${LEAGUES}/${encodeURIComponent(league)}/Items/${String(itemId)}/DailyStatsHistory?dayCount=${String(DAILY_HISTORY_DAYS)}${endDate === undefined ? '' : `&endDate=${endDate}`}`,
      response: z.object({
        DailyStats: z.array(z.object({ Time: z.string() })),
        HasMore: z.boolean(),
      }),
    }),
  },
})
