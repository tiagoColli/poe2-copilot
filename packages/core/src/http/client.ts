import { AsyncResource } from 'node:async_hooks'
import { Agent, errors, interceptors, type Dispatcher } from 'undici'
import type { Config } from '../config.ts'
import type { Logger } from '../logger.ts'
import { appVersion } from '../version.ts'
import {
  defaultClock,
  type CallContext,
  type Clock,
  type LogLevel,
} from './context.ts'
import { cachedGet } from './cache.ts'
import { deniedHostOf, isForbiddenUrl } from './forbidden-url.ts'
import { fetchedAtFrom } from './cache-policy.ts'
import type { HttpCacheStore } from './cache-store.ts'
import {
  HttpAuthError,
  HttpDeniedHostError,
  HttpForbiddenUrlError,
  HttpOriginError,
  HttpRequestError,
  HttpStatusError,
  RateLimitWaitError,
} from './errors.ts'
import { rateLimitInterceptor } from './interceptors/rate-limit.ts'
import { userAgentInterceptor } from './interceptors/user-agent.ts'
import { createLimiter } from './limiter.ts'
import { toNetworkError } from './network-error.ts'
import { createRetryCallback, MAX_RETRIES } from './retry-policy.ts'
import {
  defaultSources,
  type DefaultSource,
  type SourceSettings,
} from './sources.ts'
import { scrubUrl } from './url.ts'

export type HttpRequestInit = {
  method?: Dispatcher.HttpMethod
  headers?: Record<string, string>
  body?: string | Buffer | Uint8Array
  endpoint?: string
  maxWaitMs?: number
  signal?: AbortSignal
}

export type HttpResponse = Dispatcher.ResponseData & { fetchedAt: Date }

export type CachedGetInit = Omit<HttpRequestInit, 'method' | 'body'>

export type CachedResponse = {
  statusCode: number
  headers: Dispatcher.ResponseData['headers']
  body: Buffer
  fetchedAt: Date
  cache: 'hit' | 'miss' | 'revalidated' | 'bypass'
}

export type HttpCacheOptions = {
  store: HttpCacheStore
  revalidateWindowMs?: number
  maxEntryBytes?: number
  storeTimeoutMs?: number
}

export type HttpClient<S extends string = DefaultSource> = {
  request(
    source: S,
    url: string | URL,
    init?: HttpRequestInit,
  ): Promise<HttpResponse>
  get(
    source: S,
    url: string | URL,
    init?: Omit<HttpRequestInit, 'method'>,
  ): Promise<HttpResponse>
  getCached(
    source: S,
    url: string | URL,
    init?: CachedGetInit,
  ): Promise<CachedResponse>
  close(): Promise<void>
}

export type HttpClientOptions<S extends string> = {
  config: Pick<Config, 'HTTP_CONTACT' | 'HTTP_MAX_WAIT_MS'>
  logger: Logger
  sources?: Readonly<Record<S, SourceSettings>>
  dispatcher?: Dispatcher
  clock?: Clock
  version?: string
  cache?: HttpCacheOptions
}

const RETRY_STATUSES = [429, 502, 503, 504]

function cacheLimits(cache: HttpCacheOptions | undefined) {
  const limits = {
    revalidateWindowMs: cache?.revalidateWindowMs ?? 3_600_000,
    maxEntryBytes: cache?.maxEntryBytes ?? 5 * 1024 * 1024,
    storeTimeoutMs: cache?.storeTimeoutMs ?? 1000,
  }
  if (!(Number.isFinite(limits.storeTimeoutMs) && limits.storeTimeoutMs > 0)) {
    throw new Error('http cache: storeTimeoutMs must be a positive number')
  }
  if (!(
    Number.isSafeInteger(limits.maxEntryBytes) && limits.maxEntryBytes >= 0
  )) {
    throw new Error('http cache: maxEntryBytes must be a whole number ≥ 0')
  }
  if (!(
    Number.isFinite(limits.revalidateWindowMs) && limits.revalidateWindowMs >= 0
  )) {
    throw new Error('http cache: revalidateWindowMs must be a number ≥ 0')
  }
  return limits
}

function resolveTarget(
  sources: Readonly<Record<string, SourceSettings>>,
  source: string,
  url: string | URL,
): URL {
  if (!Object.hasOwn(sources, source)) {
    throw new HttpRequestError(source, `${source}: unknown HTTP source`)
  }
  const target = URL.parse(url)
  if (target === null) {
    throw new HttpRequestError(source, `${source}: invalid URL`)
  }
  if (isForbiddenUrl(target)) {
    throw new HttpForbiddenUrlError(source)
  }
  const denied = deniedHostOf(target)
  if (denied !== undefined) {
    throw new HttpDeniedHostError(source, denied)
  }
  const origin = sources[source]?.origin
  if (
    origin !== undefined &&
    (target.origin !== origin || !origin.startsWith(`${target.protocol}//`))
  ) {
    throw new HttpOriginError(source, origin)
  }
  return target
}

export function userAgent(version: string, contact: string): string {
  return `poe2-copilot/${version} (contact: ${contact})`
}

export function createHttpClient<S extends string = DefaultSource>({
  config,
  logger,
  sources = defaultSources as unknown as Readonly<Record<S, SourceSettings>>,
  dispatcher,
  clock = defaultClock,
  version = appVersion(),
  cache,
}: HttpClientOptions<S>): HttpClient<S> {
  const base = dispatcher ?? new Agent()
  const limiter = createLimiter({ clock, sources })
  const composed = base.compose(
    userAgentInterceptor(userAgent(version, config.HTTP_CONTACT)),
    rateLimitInterceptor({ limiter, clock }),
    interceptors.retry({
      retry: createRetryCallback({ clock }),
      maxRetries: MAX_RETRIES,
      statusCodes: RETRY_STATUSES,
    }),
  )

  async function send(
    source: S,
    target: URL,
    init: HttpRequestInit,
  ): Promise<HttpResponse> {
    const method = init.method ?? 'GET'
    const scrubbed = scrubUrl(target)
    const log = AsyncResource.bind(
      (level: LogLevel, fields: Record<string, unknown>) => {
        logger[level](fields, 'http request')
      },
    )
    const ctx: CallContext = {
      source,
      endpoint: init.endpoint ?? 'default',
      method,
      url: scrubbed,
      maxWaitMs:
        init.maxWaitMs ?? sources[source].maxWaitMs ?? config.HTTP_MAX_WAIT_MS,
      waitedMs: 0,
      attempt: 0,
      ...(sources[source].retryOn429 === false ? { retryOn429: false } : {}),
      log,
      ...(init.signal === undefined ? {} : { signal: init.signal }),
    }
    const options: Dispatcher.RequestOptions & { poe2: CallContext } = {
      origin: target.origin,
      path: `${target.pathname}${target.search}`,
      method,
      headers: init.headers ?? {},
      poe2: ctx,
      ...(init.body === undefined ? {} : { body: init.body }),
      ...(init.signal === undefined ? {} : { signal: init.signal }),
    }

    let response: Dispatcher.ResponseData
    try {
      response = await composed.request(options)
    } catch (error) {
      if (
        error instanceof errors.RequestRetryError &&
        error.statusCode === 429 &&
        ctx.retryOn429 === false
      ) {
        const snap = limiter.snapshot(limiter.keyFor(source, ctx.endpoint))
        throw new RateLimitWaitError(
          source,
          snap?.policy,
          Math.max(0, (snap?.blockedUntil ?? 0) - clock.now()),
          ctx.maxWaitMs,
          '429',
        )
      }
      if (
        error instanceof errors.RequestRetryError &&
        RETRY_STATUSES.includes(error.statusCode)
      ) {
        throw new HttpStatusError(
          source,
          error.statusCode,
          ctx.attempt,
          scrubbed,
        )
      }
      throw error
    }
    const fetchedAt = fetchedAtFrom(response.headers, clock.now())
    if (response.statusCode === 401 || response.statusCode === 403) {
      await response.body.dump()
      throw new HttpAuthError(source, response.statusCode, scrubbed)
    }
    return Object.assign(response, { fetchedAt })
  }

  async function request(
    source: S,
    url: string | URL,
    init: HttpRequestInit = {},
  ): Promise<HttpResponse> {
    const target = resolveTarget(sources, source, url)
    try {
      return await send(source, target, init)
    } catch (error) {
      throw toNetworkError(error, source, target)
    }
  }

  const cacheDeps = {
    request,
    sources,
    store: cache?.store,
    clock,
    logger,
    ...cacheLimits(cache),
  }

  return {
    request,
    get: (source, url, init = {}) =>
      request(source, url, { ...init, method: 'GET' }),
    async getCached(source, url, init = {}) {
      const target = resolveTarget(sources, source, url)
      return cachedGet(cacheDeps, source, target, init)
    },
    async close() {
      if (dispatcher === undefined) await base.close()
    },
  }
}
