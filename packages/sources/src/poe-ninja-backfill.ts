import { z } from 'zod'
import { defineEndpoint, defineSource } from './define.ts'
import { EXCHANGE_TYPES, poeNinja, UNIQUE_TYPES } from './poe-ninja.ts'

export {
  EXCHANGE_TYPES,
  UNIQUE_TYPES,
  type ExchangeType,
  type UniqueType,
} from './poe-ninja.ts'

const ECONOMY = `${poeNinja.origin}/poe2/api/economy`
const BACKFILL_MAX_WAIT_MS = 900_000

const league = z.string().min(1)
const id = z.string().min(1)
const exchangeType = z.enum(EXCHANGE_TYPES)
const uniqueType = z.enum(UNIQUE_TYPES)

const query = (values: Record<string, string>) =>
  Object.entries(values)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&')

export const poeNinjaBackfill = defineSource({
  ...poeNinja,
  cacheTtlMs: 0,
  rateLimit: {
    rules: poeNinja.rateLimit.rules,
    maxWaitMs: BACKFILL_MAX_WAIT_MS,
  },
  endpoints: {
    leagues: poeNinja.endpoints.leagues,
    'exchange-overview': defineEndpoint({
      params: z.object({ league, type: exchangeType }),
      url: params => `${ECONOMY}/exchange/current/overview?${query(params)}`,
      response: z.object({
        core: z.object({
          items: z.array(z.unknown()),
          rates: z.record(z.string(), z.unknown()),
        }),
        lines: z.array(z.unknown()),
        items: z.array(z.object({ detailsId: z.string().optional() })),
      }),
    }),
    'exchange-details': defineEndpoint({
      params: z.object({ league, type: exchangeType, id }),
      url: params => `${ECONOMY}/exchange/current/details?${query(params)}`,
      response: z.object({ pairs: z.array(z.unknown()) }),
    }),
    'unique-overview': defineEndpoint({
      params: z.object({ league, type: uniqueType }),
      url: params => `${ECONOMY}/stash/current/item/overview?${query(params)}`,
      response: z.object({
        core: z.object({}).optional(),
        lines: z.array(z.object({ id: z.union([z.number(), z.string()]) })),
      }),
    }),
    'unique-history': defineEndpoint({
      params: z.object({ league, type: uniqueType, id }),
      url: params => `${ECONOMY}/stash/current/item/history?${query(params)}`,
      response: z.array(z.object({ daysAgo: z.number() })),
    }),
  },
})
