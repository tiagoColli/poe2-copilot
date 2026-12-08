import {
  isDeniedHost,
  isSecureUrl,
  type RuleTuple,
  type SourceSettings,
} from '@poe2/core'
import type { z } from 'zod'

type EndpointBase<P extends z.ZodType, R extends z.ZodType> = {
  params: P
  url(params: z.output<P>): string
  response: R
}

export type GetEndpoint<
  P extends z.ZodType = z.ZodType,
  R extends z.ZodType = z.ZodType,
> = EndpointBase<P, R> & {
  method?: 'GET'
  /** Overrides the source TTL for this endpoint. 0 means "not cached". */
  cacheTtlMs?: number
  /** `text` hands the response schema the body as a UTF-8 string. Default `json`. */
  parse?: 'json' | 'text'
  body?: never
}

/** A POST sends `body(params)` as JSON. It is never cached and never retried. */
export type PostEndpoint<
  P extends z.ZodType = z.ZodType,
  R extends z.ZodType = z.ZodType,
> = EndpointBase<P, R> & {
  method: 'POST'
  body(params: z.output<P>): unknown
  cacheTtlMs?: never
  parse?: 'json'
}

export type SourceEndpoint<
  P extends z.ZodType = z.ZodType,
  R extends z.ZodType = z.ZodType,
> = GetEndpoint<P, R> | PostEndpoint<P, R>

export type SourceEndpoints = Record<string, SourceEndpoint>

export type SourceAdapter<
  N extends string = string,
  E extends SourceEndpoints = SourceEndpoints,
> = {
  name: N
  /**
   * The source may run only from the user's own machine, such as trade2. A
   * hosted server refuses it before any request is made.
   */
  localOnly?: true
  /**
   * Scheme, host and port of the source, such as `https://example.com`. The
   * client refuses a request of this source to any other origin.
   */
  origin: string
  rateLimit: { rules: RuleTuple[]; maxWaitMs?: number; retryOn429?: false }
  /** 0 means "not cached". */
  cacheTtlMs: number
  endpoints: E
}

export function defineEndpoint<P extends z.ZodType, R extends z.ZodType>(
  endpoint: SourceEndpoint<P, R>,
): SourceEndpoint<P, R> {
  return endpoint
}

export function defineSource<const N extends string, E extends SourceEndpoints>(
  source: SourceAdapter<N, E>,
): SourceAdapter<N, E> {
  return source
}

const atLeast = (min: number, value: number) =>
  Number.isFinite(value) && value >= min

function checkTtl(owner: string, ttl: number): void {
  if (!atLeast(0, ttl))
    throw new Error(`${owner}: cacheTtlMs must be 0 or more`)
}

function checkRateLimit({ name, rateLimit }: SourceAdapter): void {
  const { rules, maxWaitMs, retryOn429 } = rateLimit
  if (retryOn429 !== undefined && (retryOn429 as unknown) !== false) {
    throw new Error(`${name}: retryOn429 can only be false`)
  }
  if (rules.length === 0) {
    throw new Error(`${name}: rateLimit needs at least one rule`)
  }
  for (const { hits, periodS, restrictS } of rules) {
    if (
      !Number.isInteger(hits) ||
      !Number.isInteger(periodS) ||
      hits < 1 ||
      periodS < 1
    ) {
      throw new Error(
        `${name}: a rate-limit rule needs hits and periodS of 1 or more`,
      )
    }
    if (!atLeast(0, restrictS)) {
      throw new Error(`${name}: a rate-limit rule needs restrictS of 0 or more`)
    }
  }
  if (maxWaitMs !== undefined && !atLeast(0, maxWaitMs)) {
    throw new Error(`${name}: maxWaitMs must be 0 or more`)
  }
}

function checkOrigin({ name, origin }: SourceAdapter): string {
  const parsed = typeof origin === 'string' ? URL.parse(origin) : null
  if (parsed === null || parsed.origin !== origin || !isSecureUrl(origin)) {
    throw new Error(
      `${name}: origin must be an origin such as https://example.com`,
    )
  }
  if (isDeniedHost(parsed)) {
    throw new Error(`${name}: origin ${origin} is a links-only site`)
  }
  return origin
}

const LOCAL_ONLY_SOURCES: ReadonlySet<string> = new Set(['trade2'])

function checkLocalOnly({ name, localOnly }: SourceAdapter): void {
  if (LOCAL_ONLY_SOURCES.has(name) && localOnly !== true) {
    throw new Error(
      `${name}: this source runs only from a local install, so it needs localOnly: true`,
    )
  }
}

function settingsOf(adapter: SourceAdapter): SourceSettings {
  checkLocalOnly(adapter)
  const origin = checkOrigin(adapter)
  checkRateLimit(adapter)
  checkTtl(adapter.name, adapter.cacheTtlMs)
  const endpointCacheTtlMs: Record<string, number> = {}
  for (const [name, endpoint] of Object.entries(adapter.endpoints)) {
    if (endpoint.cacheTtlMs !== undefined) {
      checkTtl(`${adapter.name} ${name}`, endpoint.cacheTtlMs)
      endpointCacheTtlMs[name] = endpoint.cacheTtlMs
    }
  }
  const { rules, maxWaitMs, retryOn429 } = adapter.rateLimit
  return {
    origin,
    rules,
    ...(maxWaitMs === undefined ? {} : { maxWaitMs }),
    ...(retryOn429 === false ? { retryOn429 } : {}),
    cacheTtlMs: adapter.cacheTtlMs,
    ...(Object.keys(endpointCacheTtlMs).length === 0
      ? {}
      : { endpointCacheTtlMs }),
  }
}

export function sourceSettings<const A extends readonly SourceAdapter[]>(
  adapters: A,
): Record<A[number]['name'], SourceSettings> {
  const settings = new Map<string, SourceSettings>()
  for (const adapter of adapters) {
    if (settings.has(adapter.name)) {
      throw new Error(`two source adapters are named ${adapter.name}`)
    }
    settings.set(adapter.name, settingsOf(adapter))
  }
  return Object.fromEntries(settings) as Record<
    A[number]['name'],
    SourceSettings
  >
}
