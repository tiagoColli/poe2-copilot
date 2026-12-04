import { describe, expect, test } from 'vitest'
import {
  cacheTtlMs,
  entryFromResponse,
  fetchedAtFrom,
  hasNoStore,
  isCacheableRequest,
  planLookup,
  refreshedEntry,
  type EntryInput,
  type ResponseHeaders,
} from './cache-policy.ts'
import type { HttpCacheEntry } from './cache-store.ts'

const RULES = [{ hits: 1, periodS: 1, restrictS: 0 }]
const HOUR = 3_600_000

describe('cacheTtlMs', () => {
  const withLeagues = {
    rules: RULES,
    cacheTtlMs: 300_000,
    endpointCacheTtlMs: { leagues: HOUR },
  }

  test('T1 returns the source TTL', () => {
    expect(cacheTtlMs({ rules: RULES, cacheTtlMs: 300_000 }, 'default')).toBe(
      300_000,
    )
  })

  test('T2 endpoint TTL overrides the source TTL', () => {
    expect(cacheTtlMs(withLeagues, 'leagues')).toBe(HOUR)
  })

  test('T3 an endpoint without its own TTL uses the source TTL', () => {
    expect(cacheTtlMs(withLeagues, 'items')).toBe(300_000)
  })

  test('T4 default has no special case', () => {
    expect(cacheTtlMs(withLeagues, 'default')).toBe(300_000)
  })

  test('T5 endpoint TTL 0 disables caching', () => {
    expect(
      cacheTtlMs(
        {
          rules: RULES,
          cacheTtlMs: 300_000,
          endpointCacheTtlMs: { leagues: 0 },
        },
        'leagues',
      ),
    ).toBeUndefined()
  })

  test('T6 an endpoint TTL turns caching on for a source without one', () => {
    const settings = { rules: RULES, endpointCacheTtlMs: { leagues: 60_000 } }
    expect(cacheTtlMs(settings, 'leagues')).toBe(60_000)
    expect(cacheTtlMs(settings, 'search')).toBeUndefined()
  })

  test('T7 no TTL means not cached', () => {
    expect(cacheTtlMs({ rules: RULES }, 'default')).toBeUndefined()
  })

  test.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    'T8 a TTL of %s means not cached',
    ttl => {
      expect(cacheTtlMs({ rules: RULES, cacheTtlMs: ttl }, 'default')).toBe(
        undefined,
      )
      expect(
        cacheTtlMs(
          { rules: RULES, cacheTtlMs: 300_000, endpointCacheTtlMs: { e: ttl } },
          'e',
        ),
      ).toBeUndefined()
    },
  )

  test('an inherited property name is not an endpoint', () => {
    expect(
      cacheTtlMs(
        { rules: RULES, cacheTtlMs: 300_000, endpointCacheTtlMs: {} },
        'toString',
      ),
    ).toBe(300_000)
  })
})

describe('isCacheableRequest', () => {
  test('B1 a GET with no headers is cacheable', () => {
    expect(isCacheableRequest('GET', {})).toBe(true)
    expect(isCacheableRequest('GET')).toBe(true)
  })

  test('B2 an accept header does not matter', () => {
    expect(isCacheableRequest('GET', { accept: 'application/json' })).toBe(true)
  })

  test.each([
    { Authorization: 'Bearer x' },
    { authorization: 'Bearer x' },
    { 'If-None-Match': '"a"' },
    { 'if-modified-since': 'Wed, 01 Jan 2026 00:00:00 GMT' },
    { Cookie: 'POESESSID=x' },
    { cookie: 'POESESSID=x' },
  ])('B3–B5, B7 %o bypasses the cache', headers => {
    expect(isCacheableRequest('GET', headers)).toBe(false)
  })

  test.each(['POST', 'HEAD'])('B6 %s is never cached', method => {
    expect(isCacheableRequest(method, {})).toBe(false)
  })
})

describe('hasNoStore', () => {
  test.each([
    ['N1', 'no-store', true],
    ['N2', 'public, max-age=60, No-Store', true],
    ['N3', ['max-age=60', 'no-store'], true],
    ['N4', 'no-cache', false],
    ['N5', 'max-age=14400', false],
    ['N6', 'no-storefront', false],
    ['N7', undefined, false],
    ['N7', '', false],
  ] as const)('%s %o → %s', (_id, value, expected) => {
    expect(hasNoStore(value as string | string[] | undefined)).toBe(expected)
  })
})

describe('fetchedAtFrom', () => {
  const R = 10_000_000

  test.each<[string, ResponseHeaders, number]>([
    ['G1 missing', {}, R],
    ['G2 zero', { age: '0' }, R],
    ['G3 trade2 CDN hit', { age: '7189' }, R - 7_189_000],
    ['G4 first value of two', { age: ['10', '20'] }, R - 10_000],
    ['G5 negative', { age: '-5' }, R],
    ['G5 not a number', { age: 'abc' }, R],
    ['G5 decimal', { age: '1.5' }, R],
    ['G5 empty', { age: '' }, R],
    ['G6 padded', { age: ' 30 ' }, R - 30_000],
    ['G7 huge', { age: '99999999999' }, R - 99_999_999_999_000],
  ])('%s', (_name, headers, expected) => {
    expect(fetchedAtFrom(headers, R).getTime()).toBe(expected)
  })
})

function entry(overrides: Partial<HttpCacheEntry> = {}): HttpCacheEntry {
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from('{}'),
    etag: null,
    lastModified: null,
    fetchedAt: new Date(0),
    staleAt: new Date(S),
    deleteAt: new Date(S + HOUR),
    ...overrides,
  }
}

const S = 300_000

describe('planLookup', () => {
  test('L1 no entry → fetch', () => {
    expect(planLookup(undefined, 0)).toEqual({ kind: 'fetch' })
  })

  test('L2 before staleAt → hit', () => {
    expect(planLookup(entry({ etag: '"v1"' }), S - 1)).toEqual({ kind: 'hit' })
  })

  test('L3 stale at staleAt', () => {
    expect(planLookup(entry({ etag: '"v1"' }), S).kind).toBe('revalidate')
  })

  test('L4 after staleAt → revalidate', () => {
    expect(planLookup(entry({ etag: '"v1"' }), S + 1).kind).toBe('revalidate')
  })

  test('L5 an etag sends if-none-match', () => {
    expect(planLookup(entry({ etag: '"v1"' }), S)).toEqual({
      kind: 'revalidate',
      headers: { 'if-none-match': '"v1"' },
    })
  })

  test('L6 last-modified alone sends if-modified-since', () => {
    const lastModified = 'Wed, 01 Jan 2026 00:00:00 GMT'
    expect(planLookup(entry({ lastModified }), S)).toEqual({
      kind: 'revalidate',
      headers: { 'if-modified-since': lastModified },
    })
  })

  test('L7 both validators send both headers', () => {
    const lastModified = 'Wed, 01 Jan 2026 00:00:00 GMT'
    expect(planLookup(entry({ etag: '"v1"', lastModified }), S)).toEqual({
      kind: 'revalidate',
      headers: { 'if-none-match': '"v1"', 'if-modified-since': lastModified },
    })
  })

  test('L8 stale without validators → fetch', () => {
    expect(planLookup(entry(), S)).toEqual({ kind: 'fetch' })
  })
})

describe('entryFromResponse', () => {
  const R = 1_000_000

  function input(overrides: Partial<EntryInput> = {}): EntryInput {
    return {
      statusCode: 200,
      headers: { etag: '"v1"' },
      body: Buffer.alloc(10),
      receivedAtMs: R,
      ttlMs: 300_000,
      revalidateWindowMs: HOUR,
      maxEntryBytes: 100,
      ...overrides,
    }
  }

  test('R1 a 200 with an etag is kept for TTL + the revalidation window', () => {
    expect(entryFromResponse(input())).toEqual({
      status: 200,
      headers: { etag: '"v1"' },
      body: Buffer.alloc(10),
      etag: '"v1"',
      lastModified: null,
      fetchedAt: new Date(R),
      staleAt: new Date(R + 300_000),
      deleteAt: new Date(R + 3_900_000),
    })
  })

  test('R2 without validators deleteAt = staleAt', () => {
    const result = entryFromResponse(input({ headers: {} }))
    expect(result?.deleteAt).toEqual(new Date(R + 300_000))
    expect(result?.staleAt).toEqual(new Date(R + 300_000))
  })

  test('R2 an empty etag is no validator', () => {
    const result = entryFromResponse(input({ headers: { etag: '' } }))
    expect(result?.etag).toBeNull()
    expect(result?.deleteAt).toEqual(new Date(R + 300_000))
  })

  test('R3 no-store is not stored', () => {
    expect(
      entryFromResponse(
        input({ headers: { etag: '"v1"', 'cache-control': 'no-store' } }),
      ),
    ).toBeUndefined()
  })

  test('R4 no-cache with an etag is stored: our TTL wins', () => {
    const result = entryFromResponse(
      input({ headers: { etag: '"v1"', 'cache-control': 'no-cache' } }),
    )
    expect(result?.staleAt).toEqual(new Date(R + 300_000))
  })

  test('R5 Age moves fetchedAt back but not staleAt', () => {
    const result = entryFromResponse(
      input({ headers: { etag: '"v1"', age: '7189' } }),
    )
    expect(result?.fetchedAt).toEqual(new Date(R - 7_189_000))
    expect(result?.staleAt).toEqual(new Date(R + 300_000))
  })

  test.each([203, 204, 206, 301, 304, 404, 500])(
    'R6 status %i is not stored',
    statusCode => {
      expect(entryFromResponse(input({ statusCode }))).toBeUndefined()
    },
  )

  test('R7 the size cap is inclusive', () => {
    expect(entryFromResponse(input({ body: Buffer.alloc(100) }))).toBeDefined()
    expect(
      entryFromResponse(input({ body: Buffer.alloc(101) })),
    ).toBeUndefined()
    expect(entryFromResponse(input({ body: Buffer.alloc(0) }))).toBeDefined()
  })

  test('R8 set-cookie is dropped, content-type kept', () => {
    const result = entryFromResponse(
      input({
        headers: {
          'set-cookie': ['__cf_bm=abc; path=/'],
          'content-type': 'application/json',
        },
      }),
    )
    expect(result?.headers).toEqual({ 'content-type': 'application/json' })
  })

  test('R9 undefined header values are left out', () => {
    const result = entryFromResponse(
      input({
        headers: { 'content-type': 'text/plain', 'x-empty': undefined },
      }),
    )
    expect(result?.headers).toEqual({ 'content-type': 'text/plain' })
  })
})

describe('refreshedEntry', () => {
  test('a 304 moves staleAt and deleteAt from receipt and fetchedAt by Age', () => {
    const old = entry({ etag: '"v1"', body: Buffer.from('kept') })
    const result = refreshedEntry(old, {
      headers: { age: '558' },
      receivedAtMs: S,
      ttlMs: 300_000,
      revalidateWindowMs: HOUR,
    })
    expect(result).toEqual({
      ...old,
      fetchedAt: new Date(S - 558_000),
      staleAt: new Date(S + 300_000),
      deleteAt: new Date(S + 300_000 + HOUR),
    })
  })
})
