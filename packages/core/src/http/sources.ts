import type { RuleTuple } from './rate-limit-headers.ts'

export type SourceSettings = {
  rules: RuleTuple[]
  /** Scheme, host and port, as `URL.origin` prints them. Any other origin is refused. */
  origin?: string
  maxWaitMs?: number
  cacheTtlMs?: number
  endpointCacheTtlMs?: Record<string, number>
}

function rule(hits: number, periodS: number): RuleTuple {
  return { hits, periodS, restrictS: 0 }
}

const FIVE_MINUTES = 300_000

export const defaultSources = {
  ggg: { rules: [rule(1, 5)], cacheTtlMs: FIVE_MINUTES },
  trade2: { rules: [rule(1, 5)] },
  poe2scout: { rules: [rule(1, 2)], cacheTtlMs: FIVE_MINUTES },
  poe2db: { rules: [rule(1, 5)], cacheTtlMs: FIVE_MINUTES },
} as const satisfies Record<string, SourceSettings>

export type DefaultSource = keyof typeof defaultSources
