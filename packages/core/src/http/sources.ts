import type { RuleTuple } from './rate-limit-headers.ts'

export type SourceSettings = {
  rules: RuleTuple[]
  /** Scheme, host and port, as `URL.origin` prints them. Any other origin is refused. */
  origin?: string
  maxWaitMs?: number
  cacheTtlMs?: number
  endpointCacheTtlMs?: Record<string, number>
  /** `false`: a 429 ends the call with `RateLimitWaitError`, even for a GET. */
  retryOn429?: false
}

function rule(hits: number, periodS: number): RuleTuple {
  return { hits, periodS, restrictS: 0 }
}

const FIVE_MINUTES = 300_000

export const defaultSources = {
  trade2: { rules: [rule(1, 5)] },
  poe2db: { rules: [rule(1, 5)], cacheTtlMs: FIVE_MINUTES },
} as const satisfies Record<string, SourceSettings>

export type DefaultSource = keyof typeof defaultSources
