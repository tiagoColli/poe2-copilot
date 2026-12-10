import { z } from 'zod'
import { defineEndpoint, defineSource } from './define.ts'

const ORIGIN = 'https://openrouter.ai'

const count = z.number().nullish()

/** The fields of OpenRouter's stored record of a generation that we read. */
const generationRecord = z.looseObject({
  id: z.string().min(1),
  total_cost: z.number().nullish(),
  cancelled: z.boolean().nullish(),
  tokens_prompt: count,
  tokens_completion: count,
  native_tokens_cached: count,
  provider_name: z.string().nullish(),
})

export type OpenRouterGeneration = z.infer<typeof generationRecord>

/**
 * OpenRouter's lookup of a finished or stopped model call: its cost, tokens
 * and provider. It needs the API key as a bearer header, passed per call, so
 * the answer is never cached. The record appears a few seconds after the call.
 */
export const openrouter = defineSource({
  name: 'openrouter',
  origin: ORIGIN,
  rateLimit: { rules: [{ hits: 1, periodS: 1, restrictS: 0 }] },
  cacheTtlMs: 0,
  endpoints: {
    generation: defineEndpoint({
      params: z.object({ id: z.string().min(1) }),
      url: ({ id }) =>
        `${ORIGIN}/api/v1/generation?id=${encodeURIComponent(id)}`,
      response: z.looseObject({ data: generationRecord }),
    }),
  },
})
