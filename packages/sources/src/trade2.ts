import { z } from 'zod'
import { defineEndpoint, defineSource } from './define.ts'

const ORIGIN = 'https://www.pathofexile.com'
const MAX_LEAGUES = 200
const leagueId = z
  .string()
  .min(1)
  .max(100)
  .regex(/^\P{Cc}+$/u, 'holds a control character')

/** Result hashes: the site's 64 hex today; any URL-safe alphanumerics. */
const tradeHash = z.string().regex(/^[A-Za-z0-9]{1,128}$/)
/** The search's `query`, gzipped and base64url-encoded: `-` and `_` allowed, grows with the query. */
const queryId = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[A-Za-z0-9_-]+$/)

const searchBody = z.looseObject({
  query: z.looseObject({
    status: z.looseObject({
      option: z.enum([
        'available',
        'securable',
        'online',
        'onlineleague',
        'any',
      ]),
    }),
  }),
  sort: z.looseObject({}).optional(),
})

export type Trade2SearchBody = z.output<typeof searchBody>

const mod = z.looseObject({
  description: z.string(),
  domain: z.string().min(1),
  hash: z.string().min(1).optional(),
})
export const modList = z.array(mod)
export type Trade2Mod = z.output<typeof mod>

/** The item's `*Mods` arrays in key order, `pseudoMods` aside. */
export function modArrays(item: Record<string, unknown>): [string, unknown][] {
  return Object.entries(item).filter(
    ([key]) => key.endsWith('Mods') && key !== 'pseudoMods',
  )
}

const item = z.looseObject({}).superRefine((value, ctx) => {
  for (const [key, list] of modArrays(value)) {
    if (!modList.safeParse(list).success) {
      ctx.addIssue({
        code: 'custom',
        message: `${key} is not a list of mods`,
        path: [key],
      })
    }
  }
})

const isoDate = z
  .string()
  .refine(text => !Number.isNaN(new Date(text).getTime()), 'not a date')

const listing = z.looseObject({
  method: z.string().min(1),
  indexed: isoDate,
  price: z
    .looseObject({ amount: z.number(), currency: z.string().min(1) })
    .nullish(),
  fee: z.unknown().optional(),
  account: z.looseObject({
    name: z.string().min(1),
    online: z.union([
      z.null(),
      z.literal(false),
      z.looseObject({ status: z.string().optional() }),
    ]),
  }),
})

const fetchResult = z.looseObject({ id: tradeHash, listing, item })

export type Trade2FetchResult = z.output<typeof fetchResult>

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
    search: defineEndpoint({
      method: 'POST',
      params: z.object({ league: leagueId, body: searchBody }),
      url: p =>
        `${ORIGIN}/api/trade2/search/poe2/${encodeURIComponent(p.league)}`,
      body: p => p.body,
      response: z.looseObject({
        id: queryId,
        result: z.array(tradeHash).max(100),
        total: z.number().int().min(0),
        inexact: z.boolean().optional(),
        complexity: z.number().optional(),
      }),
    }),
    fetch: defineEndpoint({
      params: z.object({
        queryId,
        hashes: z.array(tradeHash).min(1).max(10),
      }),
      url: p =>
        `${ORIGIN}/api/trade2/fetch/${p.hashes.join(',')}?query=${p.queryId}`,
      response: z.looseObject({ result: z.array(fetchResult.nullable()) }),
    }),
  },
})
