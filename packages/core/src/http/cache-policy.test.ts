import { describe, expect, test } from 'vitest'
import {
  cacheTtlMs,
  entryFromResponse,
  fetchedAtFrom,
  forbidsStorage,
  isCacheableRequest,
  planLookup,
  refreshedEntry,
  type EntryInput,
  type ResponseHeaders,
} from './cache-policy.ts'
import type { HttpCacheEntry } from './cache-store.ts'
import { defaultSources } from './sources.ts'

const RULES = [{ hits: 1, periodS: 1, restrictS: 0 }]
const HOUR = 3_600_000

describe('cacheTtlMs', () => {
  const withLeagues = {
    rules: RULES,
    cacheTtlMs: 300_000,
    endpointCacheTtlMs: { leagues: HOUR },
  }

  test('returns the source TTL', () => {
    expect(cacheTtlMs({ rules: RULES, cacheTtlMs: 300_000 }, 'default')).toBe(
      300_000,
    )
  })

  test('an endpoint TTL overrides the source TTL', () => {
    expect(cacheTtlMs(withLeagues, 'leagues')).toBe(HOUR)
  })

  test('an endpoint without its own TTL uses the source TTL', () => {
    expect(cacheTtlMs(withLeagues, 'items')).toBe(300_000)
  })

  test('default has no special case', () => {
    expect(cacheTtlMs(withLeagues, 'default')).toBe(300_000)
  })

  test('an endpoint TTL of 0 disables caching', () => {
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

  test('an endpoint TTL turns caching on for a source without one', () => {
    const settings = { rules: RULES, endpointCacheTtlMs: { leagues: 60_000 } }
    expect(cacheTtlMs(settings, 'leagues')).toBe(60_000)
    expect(cacheTtlMs(settings, 'search')).toBeUndefined()
  })

  test('no TTL means not cached', () => {
    expect(cacheTtlMs({ rules: RULES }, 'default')).toBeUndefined()
  })

  test.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    'a TTL of %s means not cached',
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

  test.each([
    ['ggg', 300_000],
    ['poe-ninja', 300_000],
    ['poe2scout', 300_000],
    ['poe2db', 300_000],
    ['trade2', undefined],
  ] as const)('the default %s source caches for %s ms', (source, expected) => {
    expect(cacheTtlMs(defaultSources[source], 'default')).toBe(expected)
  })
})

describe('isCacheableRequest', () => {
  test('a request with no headers is cacheable', () => {
    expect(isCacheableRequest({})).toBe(true)
    expect(isCacheableRequest()).toBe(true)
  })

  test('an accept header does not matter', () => {
    expect(isCacheableRequest({ accept: 'application/json' })).toBe(true)
  })

  test.each([
    { Authorization: 'Bearer x' },
    { authorization: 'Bearer x' },
    { 'Proxy-Authorization': 'Basic x' },
    { 'x-api-key': 'k' },
    { Cookie: 'POESESSID=x' },
    { cookie: 'POESESSID=x' },
    { 'If-None-Match': '"a"' },
    { 'if-modified-since': 'Wed, 01 Jan 2026 00:00:00 GMT' },
    { 'If-Match': '"a"' },
    { 'if-unmodified-since': 'Wed, 01 Jan 2026 00:00:00 GMT' },
    { Range: 'bytes=0-9' },
    { 'if-range': '"a"' },
  ])('%o bypasses the cache', headers => {
    expect(isCacheableRequest(headers)).toBe(false)
  })
})

describe('forbidsStorage', () => {
  test.each([
    ['no-store', true],
    ['public, max-age=60, No-Store', true],
    [['max-age=60', 'no-store'], true],
    ['private', true],
    ['Private, max-age=0', true],
    ['private="set-cookie"', true],
    ['no-cache', false],
    ['max-age=14400', false],
    ['no-storefront', false],
    ['privately', false],
    [undefined, false],
    ['', false],
  ] as const)('%o → %s', (value, expected) => {
    expect(forbidsStorage(value as string | string[] | undefined)).toBe(
      expected,
    )
  })
})

describe('fetchedAtFrom', () => {
  const R = 10_000_000

  test.each<[string, ResponseHeaders, number]>([
    ['missing', {}, R],
    ['zero', { age: '0' }, R],
    ['trade2 CDN hit', { age: '7189' }, R - 7_189_000],
    ['first value of two', { age: ['10', '20'] }, R - 10_000],
    ['negative', { age: '-5' }, R],
    ['not a number', { age: 'abc' }, R],
    ['decimal', { age: '1.5' }, R],
    ['empty', { age: '' }, R],
    ['padded', { age: ' 30 ' }, R - 30_000],
    ['huge but a valid date', { age: '99999999999' }, R - 99_999_999_999_000],
    ['beyond a safe integer', { age: '99999999999999999' }, R],
    ['a safe integer past the date range', { age: '9007199254740991' }, R],
  ])('age %s', (_name, headers, expected) => {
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
  test('no entry → fetch', () => {
    expect(planLookup(undefined, 0)).toEqual({ kind: 'fetch' })
  })

  test('before staleAt → hit', () => {
    expect(planLookup(entry({ etag: '"v1"' }), S - 1)).toEqual({ kind: 'hit' })
  })

  test('stale at staleAt', () => {
    expect(planLookup(entry({ etag: '"v1"' }), S).kind).toBe('revalidate')
  })

  test('after staleAt → revalidate', () => {
    expect(planLookup(entry({ etag: '"v1"' }), S + 1).kind).toBe('revalidate')
  })

  test('an etag sends if-none-match', () => {
    expect(planLookup(entry({ etag: '"v1"' }), S)).toEqual({
      kind: 'revalidate',
      headers: { 'if-none-match': '"v1"' },
    })
  })

  test('last-modified alone sends if-modified-since', () => {
    const lastModified = 'Wed, 01 Jan 2026 00:00:00 GMT'
    expect(planLookup(entry({ lastModified }), S)).toEqual({
      kind: 'revalidate',
      headers: { 'if-modified-since': lastModified },
    })
  })

  test('both validators send both headers', () => {
    const lastModified = 'Wed, 01 Jan 2026 00:00:00 GMT'
    expect(planLookup(entry({ etag: '"v1"', lastModified }), S)).toEqual({
      kind: 'revalidate',
      headers: { 'if-none-match': '"v1"', 'if-modified-since': lastModified },
    })
  })

  test('stale without validators → fetch', () => {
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

  test('a 200 with an etag is kept for TTL + the revalidation window', () => {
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

  test('without validators deleteAt = staleAt', () => {
    const result = entryFromResponse(input({ headers: {} }))
    expect(result?.deleteAt).toEqual(new Date(R + 300_000))
    expect(result?.staleAt).toEqual(new Date(R + 300_000))
  })

  test('an empty etag is no validator', () => {
    const result = entryFromResponse(input({ headers: { etag: '' } }))
    expect(result?.etag).toBeNull()
    expect(result?.deleteAt).toEqual(new Date(R + 300_000))
  })

  test.each(['no-store', 'private'])('%s is not stored', cacheControl => {
    expect(
      entryFromResponse(
        input({ headers: { etag: '"v1"', 'cache-control': cacheControl } }),
      ),
    ).toBeUndefined()
  })

  test('no-cache with an etag is stored: our TTL wins', () => {
    const result = entryFromResponse(
      input({ headers: { etag: '"v1"', 'cache-control': 'no-cache' } }),
    )
    expect(result?.staleAt).toEqual(new Date(R + 300_000))
  })

  test('Age moves fetchedAt back but not staleAt', () => {
    const result = entryFromResponse(
      input({ headers: { etag: '"v1"', age: '7189' } }),
    )
    expect(result?.fetchedAt).toEqual(new Date(R - 7_189_000))
    expect(result?.staleAt).toEqual(new Date(R + 300_000))
  })

  test.each([203, 204, 206, 301, 304, 404, 500])(
    'status %i is not stored',
    statusCode => {
      expect(entryFromResponse(input({ statusCode }))).toBeUndefined()
    },
  )

  test('the size cap is inclusive', () => {
    expect(entryFromResponse(input({ body: Buffer.alloc(100) }))).toBeDefined()
    expect(
      entryFromResponse(input({ body: Buffer.alloc(101) })),
    ).toBeUndefined()
    expect(entryFromResponse(input({ body: Buffer.alloc(0) }))).toBeDefined()
  })

  test('set-cookie, age and hop-by-hop headers are dropped, content-type kept', () => {
    const result = entryFromResponse(
      input({
        headers: {
          'Set-Cookie': ['__cf_bm=abc; path=/'],
          Age: '30',
          connection: 'keep-alive',
          'keep-alive': 'timeout=5',
          'transfer-encoding': 'chunked',
          'content-type': 'application/json',
        },
      }),
    )
    expect(result?.headers).toStrictEqual({
      'content-type': 'application/json',
    })
  })

  test('undefined header values are left out', () => {
    const result = entryFromResponse(
      input({
        headers: { 'content-type': 'text/plain', 'x-empty': undefined },
      }),
    )
    expect(result?.headers).toStrictEqual({ 'content-type': 'text/plain' })
  })
})

describe('refreshedEntry', () => {
  test('a 304 moves staleAt and deleteAt from receipt and fetchedAt by Age', () => {
    const old = entry({ etag: '"v1"', body: Buffer.from('kept') })
    const result = refreshedEntry(old, {
      headers: { age: '558' },
      receivedAtMs: S + 7000,
      ttlMs: 300_000,
      revalidateWindowMs: HOUR,
    })
    expect(result).toEqual({
      ...old,
      fetchedAt: new Date(S + 7000 - 558_000),
      staleAt: new Date(S + 7000 + 300_000),
      deleteAt: new Date(S + 7000 + 300_000 + HOUR),
    })
  })
})
