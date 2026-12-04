import type { HttpCacheEntry } from './cache-store.ts'
import type { SourceSettings } from './sources.ts'

export type ResponseHeaders = Record<string, string | string[] | undefined>

export type LookupPlan =
  | { kind: 'fetch' }
  | { kind: 'hit' }
  | { kind: 'revalidate'; headers: Record<string, string> }

const BYPASS_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'cookie',
  'if-none-match',
  'if-modified-since',
  'if-match',
  'if-unmodified-since',
  'range',
  'if-range',
])

const UNSTORED_HEADERS = new Set([
  'set-cookie',
  'age',
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
  'trailer',
  'te',
])

function usableTtl(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0
    ? value
    : undefined
}

export function cacheTtlMs(
  settings: SourceSettings,
  endpoint: string,
): number | undefined {
  const perEndpoint = settings.endpointCacheTtlMs
  if (perEndpoint !== undefined && Object.hasOwn(perEndpoint, endpoint)) {
    return usableTtl(perEndpoint[endpoint])
  }
  return usableTtl(settings.cacheTtlMs)
}

export function isCacheableRequest(
  headers: Record<string, string> = {},
): boolean {
  return !Object.keys(headers).some(name =>
    BYPASS_HEADERS.has(name.toLowerCase()),
  )
}

function headerValues(headers: ResponseHeaders, name: string): string[] {
  const values: string[] = []
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name || value === undefined) continue
    values.push(...(Array.isArray(value) ? value : [value]))
  }
  return values
}

function firstHeader(
  headers: ResponseHeaders,
  name: string,
): string | undefined {
  return headerValues(headers, name)[0]
}

function nonEmpty(value: string | undefined): string | null {
  return value === undefined || value === '' ? null : value
}

export function forbidsStorage(
  cacheControl: string | string[] | undefined,
): boolean {
  if (cacheControl === undefined) return false
  const values = Array.isArray(cacheControl) ? cacheControl : [cacheControl]
  return values.some(value =>
    value
      .split(',')
      .some(directive =>
        ['no-store', 'private'].includes(
          (directive.split('=')[0] ?? '').trim().toLowerCase(),
        ),
      ),
  )
}

export function fetchedAtFrom(
  headers: ResponseHeaders,
  receivedAtMs: number,
): Date {
  const raw = firstHeader(headers, 'age')?.trim()
  const ageS = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : 0
  const fetchedAt = new Date(receivedAtMs - ageS * 1000)
  return Number.isSafeInteger(ageS) && !Number.isNaN(fetchedAt.getTime())
    ? fetchedAt
    : new Date(receivedAtMs)
}

export function planLookup(
  entry: HttpCacheEntry | undefined,
  nowMs: number,
): LookupPlan {
  if (entry === undefined) return { kind: 'fetch' }
  if (nowMs < entry.staleAt.getTime()) return { kind: 'hit' }
  const headers: Record<string, string> = {}
  if (entry.etag !== null) headers['if-none-match'] = entry.etag
  if (entry.lastModified !== null) {
    headers['if-modified-since'] = entry.lastModified
  }
  return Object.keys(headers).length === 0
    ? { kind: 'fetch' }
    : { kind: 'revalidate', headers }
}

export type EntryInput = {
  statusCode: number
  headers: ResponseHeaders
  body: Buffer
  receivedAtMs: number
  ttlMs: number
  revalidateWindowMs: number
  maxEntryBytes: number
}

export function entryFromResponse({
  statusCode,
  headers,
  body,
  receivedAtMs,
  ttlMs,
  revalidateWindowMs,
  maxEntryBytes,
}: EntryInput): HttpCacheEntry | undefined {
  if (statusCode !== 200) return undefined
  if (forbidsStorage(headerValues(headers, 'cache-control'))) return undefined
  if (body.byteLength > maxEntryBytes) return undefined

  const stored: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || UNSTORED_HEADERS.has(name.toLowerCase())) {
      continue
    }
    stored[name] = value
  }
  const etag = nonEmpty(firstHeader(headers, 'etag'))
  const lastModified = nonEmpty(firstHeader(headers, 'last-modified'))
  const staleAtMs = receivedAtMs + ttlMs
  return {
    status: statusCode,
    headers: stored,
    body,
    etag,
    lastModified,
    fetchedAt: fetchedAtFrom(headers, receivedAtMs),
    staleAt: new Date(staleAtMs),
    deleteAt: deleteAtFor(etag, lastModified, staleAtMs, revalidateWindowMs),
  }
}

function deleteAtFor(
  etag: string | null,
  lastModified: string | null,
  staleAtMs: number,
  revalidateWindowMs: number,
): Date {
  const canRevalidate = etag !== null || lastModified !== null
  return new Date(canRevalidate ? staleAtMs + revalidateWindowMs : staleAtMs)
}

export type RefreshInput = {
  headers: ResponseHeaders
  receivedAtMs: number
  ttlMs: number
  revalidateWindowMs: number
}

export function refreshedEntry(
  entry: HttpCacheEntry,
  { headers, receivedAtMs, ttlMs, revalidateWindowMs }: RefreshInput,
): HttpCacheEntry {
  const staleAtMs = receivedAtMs + ttlMs
  return {
    ...entry,
    fetchedAt: fetchedAtFrom(headers, receivedAtMs),
    staleAt: new Date(staleAtMs),
    deleteAt: deleteAtFor(
      entry.etag,
      entry.lastModified,
      staleAtMs,
      revalidateWindowMs,
    ),
  }
}
