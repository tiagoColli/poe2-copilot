import type { Logger } from '../logger.ts'
import type {
  CachedGetInit,
  CachedResponse,
  HttpRequestInit,
  HttpResponse,
} from './client.ts'
import {
  cacheTtlMs,
  entryFromResponse,
  isCacheableRequest,
  planLookup,
  refreshedEntry,
} from './cache-policy.ts'
import type {
  HttpCacheEntry,
  HttpCacheKey,
  HttpCacheStore,
} from './cache-store.ts'
import type { Clock } from './context.ts'
import { readBody } from './network-error.ts'
import type { SourceSettings } from './sources.ts'
import { scrubUrl } from './url.ts'

export type CacheDeps<S extends string> = {
  request: (source: S, url: URL, init: HttpRequestInit) => Promise<HttpResponse>
  sources: Readonly<Record<S, SourceSettings>>
  store: HttpCacheStore | undefined
  clock: Clock
  logger: Logger
  revalidateWindowMs: number
  maxEntryBytes: number
  storeTimeoutMs: number
}

type LogFields = { source: string; endpoint: string; url: string }

type Lookup = {
  deps: Pick<
    CacheDeps<string>,
    | 'clock'
    | 'logger'
    | 'revalidateWindowMs'
    | 'maxEntryBytes'
    | 'storeTimeoutMs'
  >
  store: HttpCacheStore
  key: HttpCacheKey
  fields: LogFields
  ttlMs: number
}

const TIMED_OUT = Symbol('timed out')

const MAX_KEY_URL_BYTES = 2048

function errorCode(error: unknown, depth = 0): string | number | null {
  if (depth > 3 || error === null || typeof error !== 'object') return null
  const code = 'code' in error ? error.code : undefined
  if (typeof code === 'string' || typeof code === 'number') return code
  return 'cause' in error ? errorCode(error.cause, depth + 1) : null
}

function errorFields(error: unknown) {
  return {
    errorName: error instanceof Error ? error.name : typeof error,
    errorCode: errorCode(error),
  }
}

async function guard<T>(
  deps: Pick<CacheDeps<string>, 'logger' | 'storeTimeoutMs'>,
  fields: LogFields,
  op: 'get' | 'put',
  call: () => Promise<T>,
  fallback: T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<typeof TIMED_OUT>(resolve => {
    timer = setTimeout(() => {
      resolve(TIMED_OUT)
    }, deps.storeTimeoutMs)
  })
  try {
    const result = await Promise.race([Promise.resolve().then(call), timeout])
    if (result !== TIMED_OUT) return result
    deps.logger.warn(
      { ...fields, op, errorName: 'TimeoutError', errorCode: null },
      'http cache store error',
    )
  } catch (error) {
    deps.logger.warn(
      { ...fields, op, ...errorFields(error) },
      'http cache store error',
    )
  } finally {
    clearTimeout(timer)
  }
  return fallback
}

function keyUrl(target: URL): URL {
  const url = new URL(target)
  url.hash = ''
  url.username = ''
  url.password = ''
  return url
}

async function bypass<S extends string>(
  deps: CacheDeps<S>,
  source: S,
  target: URL,
  init: CachedGetInit,
): Promise<CachedResponse> {
  const response = await deps.request(source, target, {
    ...init,
    method: 'GET',
  })
  const body = await readBody(response, { source, url: target })
  return {
    statusCode: response.statusCode,
    headers: response.headers,
    body,
    fetchedAt: response.fetchedAt,
    cache: 'bypass',
  }
}

function hit(
  { deps, fields }: Lookup,
  entry: HttpCacheEntry,
  lookupAt: number,
): CachedResponse {
  deps.logger.info(
    { ...fields, cache: 'hit', ageMs: lookupAt - entry.fetchedAt.getTime() },
    'http cache',
  )
  return {
    statusCode: entry.status,
    headers: entry.headers,
    body: entry.body,
    fetchedAt: entry.fetchedAt,
    cache: 'hit',
  }
}

async function revalidated(
  { deps, store, key, fields, ttlMs }: Lookup,
  entry: HttpCacheEntry,
  response: HttpResponse,
): Promise<CachedResponse> {
  const receivedAtMs = deps.clock.now()
  await response.body.dump()
  const refreshed = refreshedEntry(entry, {
    headers: response.headers,
    receivedAtMs,
    ttlMs,
    revalidateWindowMs: deps.revalidateWindowMs,
  })
  await guard(deps, fields, 'put', () => store.put(key, refreshed), undefined)
  deps.logger.info(
    {
      ...fields,
      cache: 'revalidated',
      ageMs: receivedAtMs - refreshed.fetchedAt.getTime(),
    },
    'http cache',
  )
  return {
    statusCode: entry.status,
    headers: entry.headers,
    body: entry.body,
    fetchedAt: refreshed.fetchedAt,
    cache: 'revalidated',
  }
}

async function missed(
  { deps, store, key, fields, ttlMs }: Lookup,
  response: HttpResponse,
): Promise<CachedResponse> {
  const receivedAtMs = deps.clock.now()
  const body = await readBody(response, fields)
  const fresh = entryFromResponse({
    statusCode: response.statusCode,
    headers: response.headers,
    body,
    receivedAtMs,
    ttlMs,
    revalidateWindowMs: deps.revalidateWindowMs,
    maxEntryBytes: deps.maxEntryBytes,
  })
  if (fresh !== undefined) {
    await guard(deps, fields, 'put', () => store.put(key, fresh), undefined)
  }
  if (response.statusCode === 200 && body.byteLength > deps.maxEntryBytes) {
    deps.logger.warn(
      {
        ...fields,
        cache: 'miss',
        bytes: body.byteLength,
        maxEntryBytes: deps.maxEntryBytes,
      },
      'http cache entry over the size cap, not stored',
    )
  }
  return {
    statusCode: response.statusCode,
    headers: response.headers,
    body,
    fetchedAt: fresh?.fetchedAt ?? response.fetchedAt,
    cache: 'miss',
  }
}

export async function cachedGet<S extends string>(
  deps: CacheDeps<S>,
  source: S,
  target: URL,
  init: CachedGetInit = {},
): Promise<CachedResponse> {
  const endpoint = init.endpoint ?? 'default'
  const ttlMs = cacheTtlMs(deps.sources[source], endpoint)
  const headers = init.headers ?? {}
  const url = keyUrl(target)
  const { store } = deps
  if (
    store === undefined ||
    ttlMs === undefined ||
    !isCacheableRequest(headers) ||
    Buffer.byteLength(url.href) > MAX_KEY_URL_BYTES
  ) {
    return bypass(deps, source, target, init)
  }

  const lookup: Lookup = {
    deps,
    store,
    key: { source, method: 'GET', url: url.href },
    fields: { source, endpoint, url: scrubUrl(url) },
    ttlMs,
  }
  const lookupAt = deps.clock.now()
  const entry = await guard(
    deps,
    lookup.fields,
    'get',
    () => store.get(lookup.key, new Date(lookupAt)),
    undefined,
  )
  const plan = planLookup(entry, lookupAt)
  if (plan.kind === 'hit' && entry !== undefined) {
    return hit(lookup, entry, lookupAt)
  }

  const response = await deps.request(source, target, {
    ...init,
    method: 'GET',
    headers:
      plan.kind === 'revalidate' ? { ...headers, ...plan.headers } : headers,
  })
  if (
    plan.kind === 'revalidate' &&
    entry !== undefined &&
    response.statusCode === 304
  ) {
    return revalidated(lookup, entry, response)
  }
  return missed(lookup, response)
}
