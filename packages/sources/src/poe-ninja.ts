import { z } from 'zod'
import { defineEndpoint, defineSource } from './define.ts'

export const poeNinja = defineSource({
  name: 'poe-ninja',
  origin: 'https://poe.ninja',
  rateLimit: { rules: [{ hits: 1, periodS: 2, restrictS: 0 }] },
  cacheTtlMs: 300_000,
  endpoints: {
    leagues: defineEndpoint({
      params: z.object({}),
      url: () => 'https://poe.ninja/poe2/api/economy/leagues',
      response: z
        .array(z.object({ id: z.string().min(1), name: z.string().min(1) }))
        .min(1),
    }),
  },
})
