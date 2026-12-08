import { z } from 'zod'
import { defineEndpoint, defineSource } from './define.ts'

const ORIGIN = 'https://www.pathofexile.com'
const MAX_LEAGUES = 200
const leagueId = z
  .string()
  .min(1)
  .max(100)
  .regex(/^\P{Cc}+$/u, 'holds a control character')

export const trade2 = defineSource({
  name: 'trade2',
  origin: ORIGIN,
  localOnly: true,
  rateLimit: {
    rules: [{ hits: 1, periodS: 5, restrictS: 0 }],
    retryOn429: false,
  },
  cacheTtlMs: 300_000,
  endpoints: {
    leagues: defineEndpoint({
      params: z.object({}),
      url: () => `${ORIGIN}/api/trade2/data/leagues`,
      response: z.object({
        result: z
          .array(
            z.object({
              id: leagueId,
              realm: z.string(),
              text: z.string(),
            }),
          )
          .min(1)
          .max(MAX_LEAGUES),
      }),
    }),
  },
})
