import { describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { RateLimitWaitError } from '@poe2/core'
import { SourceRefusedError, SourceSchemaError } from './errors.ts'
import { createSources } from './sources.ts'
import {
  canonicalJson,
  fetchTrade2Listings,
  SEARCH_MEMO_MAX,
  searchListings,
  searchTrade2,
  type Trade2Sources,
} from './trade2-listings.ts'

const schemaError = (endpoint: string) =>
  new SourceSchemaError({
    source: 'trade2',
    endpoint,
    url: 'https://www.pathofexile.com/x',
    fetchedAt: new Date(0),
    cache: 'bypass',
    issues: [],
  })

type Option = 'available' | 'securable' | 'online' | 'onlineleague' | 'any'

const hashOf = (n: number) => `h${String(n)}`
const hashes = (count: number) =>
  Array.from({ length: count }, (_, n) => hashOf(n))

const body = (
  option: Option = 'securable',
  extra: Record<string, unknown> = {},
) => ({
  query: { status: { option }, ...extra },
})

function result(id: string) {
  return {
    id,
    listing: {
      method: 'psapi',
      indexed: '2026-12-08T00:00:00Z',
      price: { amount: 1, currency: 'exalted' },
      account: { name: `S#${id}`, online: null },
    },
    item: {},
  }
}

type Fetched = { endpoint: string; params: Record<string, unknown> }

/** A `sources.fetch` stand-in: search answers `searchHashes`, fetch answers one result per hash. */
function fake({
  searchHashes = hashes(3),
  total = searchHashes.length,
  fetchResult = (h: string) => result(h),
  failSearch,
  failFetch,
}: {
  searchHashes?: string[]
  total?: number
  fetchResult?: (hash: string) => ReturnType<typeof result> | null
  failSearch?: (call: number) => Error | undefined
  failFetch?: (chunk: number) => Error | undefined
} = {}) {
  const calls: Fetched[] = []
  let searches = 0
  let chunks = 0
  let queries = 0
  const fetch = vi.fn(
    (_adapter: unknown, endpoint: string, params: Record<string, unknown>) => {
      calls.push({ endpoint, params })
      if (endpoint === 'search') {
        searches += 1
        const error = failSearch?.(searches)
        if (error !== undefined) return Promise.reject(error)
        queries += 1
        return Promise.resolve({
          data: { id: `q${String(queries)}`, result: searchHashes, total },
        })
      }
      chunks += 1
      const error = failFetch?.(chunks)
      if (error !== undefined) return Promise.reject(error)
      const list = params.hashes as string[]
      return Promise.resolve({ data: { result: list.map(fetchResult) } })
    },
  )
  const sources = { fetch } as unknown as Trade2Sources
  const count = (endpoint: string) =>
    calls.filter(c => c.endpoint === endpoint).length
  return { sources, calls, count }
}

describe('canonicalJson', () => {
  test('CJ1: object keys are sorted at every depth', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(
      '{"a":{"c":3,"d":2},"b":1}',
    )
  })

  test('CJ2: arrays keep their order', () => {
    expect(canonicalJson([{ b: 1, a: 2 }, 3])).toBe('[{"a":2,"b":1},3]')
  })

  test('CJ3: an undefined value is dropped', () => {
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}')
  })

  test('CJ4: insertion order does not matter', () => {
    const outputs = [
      { c: 1, a: 2, b: 3 },
      { b: 3, c: 1, a: 2 },
      { a: 2, b: 3, c: 1 },
    ].map(canonicalJson)
    expect(new Set(outputs).size).toBe(1)
  })
})

describe('searchTrade2 memo', () => {
  const search = (
    sources: Trade2Sources,
    at: number,
    over: Partial<{ league: string; body: unknown }> = {},
  ) =>
    searchTrade2(sources, { league: 'L', body: body(), ...over } as never, {
      now: () => at,
    })

  test('MM1: the same search within 5 minutes is a hit', async () => {
    const { sources, count } = fake()
    const first = await search(sources, 0)
    const second = await search(sources, 299_999)
    expect(count('search')).toBe(1)
    expect(first.cache).toBe('miss')
    expect(second).toMatchObject({ cache: 'hit', queryId: first.queryId })
  })

  test('MM2: at 5 minutes the memo has expired', async () => {
    const { sources, count } = fake()
    await search(sources, 0)
    const second = await search(sources, 300_000)
    expect(count('search')).toBe(2)
    expect(second.cache).toBe('miss')
  })

  test('MM3: keys in another order at every depth are the same search', async () => {
    const { sources, count } = fake()
    await search(sources, 0, {
      body: {
        sort: { price: 'asc' },
        query: {
          stats: [{ type: 'and', filters: [] }],
          status: { option: 'securable' },
        },
      },
    })
    await search(sources, 1, {
      body: {
        query: {
          status: { option: 'securable' },
          stats: [{ filters: [], type: 'and' }],
        },
        sort: { price: 'asc' },
      },
    })
    expect(count('search')).toBe(1)
  })

  test('MM4: an array in another order is another search', async () => {
    const { sources, count } = fake()
    await search(sources, 0, {
      body: body('any', { stats: [{ filters: [{ id: 'a' }, { id: 'b' }] }] }),
    })
    await search(sources, 1, {
      body: body('any', { stats: [{ filters: [{ id: 'b' }, { id: 'a' }] }] }),
    })
    expect(count('search')).toBe(2)
  })

  test('MM5, MM6: another league or status is another search', async () => {
    const { sources, count } = fake()
    await search(sources, 0)
    await search(sources, 1, { league: 'M' })
    await search(sources, 2, { body: body('any') })
    expect(count('search')).toBe(3)
  })

  test('MM7: a failed search stores nothing', async () => {
    const { sources, count } = fake({
      failSearch: n =>
        n === 1
          ? new RateLimitWaitError('trade2', undefined, 1, 1, '429')
          : undefined,
    })
    await expect(search(sources, 0)).rejects.toBeInstanceOf(RateLimitWaitError)
    await search(sources, 1)
    expect(count('search')).toBe(2)
  })

  test('MM7: a schema error stores nothing', async () => {
    const { sources, count } = fake({
      failSearch: n => (n === 1 ? schemaError('search') : undefined),
    })
    await expect(search(sources, 0)).rejects.toBeInstanceOf(SourceSchemaError)
    await search(sources, 1)
    expect(count('search')).toBe(2)
  })

  test('MM8: the memo is kept per sources object', async () => {
    const a = fake()
    const b = fake()
    await search(a.sources, 0)
    await search(b.sources, 1)
    expect(a.count('search') + b.count('search')).toBe(2)
  })

  const nth = (n: number) => ({ league: `L${String(n)}` })

  test('MM9: the 101st search drops the oldest', async () => {
    const { sources, count } = fake()
    for (let n = 1; n <= SEARCH_MEMO_MAX + 1; n += 1)
      await search(sources, n, nth(n))
    await search(sources, 200, nth(1))
    expect(count('search')).toBe(SEARCH_MEMO_MAX + 2)
  })

  test('MM10: the other 100 are still stored', async () => {
    const { sources, count } = fake()
    for (let n = 1; n <= SEARCH_MEMO_MAX + 1; n += 1)
      await search(sources, n, nth(n))
    for (const n of [2, 3, SEARCH_MEMO_MAX + 1])
      await search(sources, 200, nth(n))
    expect(count('search')).toBe(SEARCH_MEMO_MAX + 1)
  })

  test('MM11: a hit does not refresh an entry', async () => {
    const { sources, count } = fake()
    await search(sources, 0, nth(0))
    await search(sources, 1, nth(1))
    expect((await search(sources, 2, nth(0))).cache).toBe('hit')
    for (let n = 2; n <= SEARCH_MEMO_MAX; n += 1)
      await search(sources, 3, nth(n))
    const again = await search(sources, 4, nth(0))
    expect(again.cache).toBe('miss')
    expect(count('search')).toBe(SEARCH_MEMO_MAX + 2)
  })

  test('MM12: a hosted sources refuses every time and stores nothing', async () => {
    const getCached = vi.fn()
    const request = vi.fn()
    const hosted = createSources(
      { getCached, request },
      {
        hosted: true,
      },
    )
    await expect(search(hosted, 0)).rejects.toBeInstanceOf(SourceRefusedError)
    await expect(search(hosted, 1)).rejects.toBeInstanceOf(SourceRefusedError)
    expect(request).not.toHaveBeenCalled()
  })
})

describe('searchListings and fetchTrade2Listings', () => {
  const run = (
    sources: Trade2Sources,
    over: Record<string, unknown> = {},
    at = 0,
  ) =>
    searchListings(
      sources,
      { league: 'L', body: body(), ...over },
      {
        now: () => at,
      },
    )
  const chunks = (calls: Fetched[]) =>
    calls
      .filter(c => c.endpoint === 'fetch')
      .map(c => c.params.hashes as string[])

  test('SL1–SL12: searchListings fetches in chunks of at most 10 and drops delisted results', async () => {
    const sl1 = fake({ searchHashes: hashes(25) })
    const out = await run(sl1.sources)
    expect(chunks(sl1.calls)).toEqual([hashes(10), hashes(20).slice(10)])
    expect(out.listings.map(l => l.id)).toEqual(hashes(20))
    for (const c of sl1.calls.filter(c => c.endpoint === 'fetch')) {
      expect(c.params.queryId).toBe(out.queryId)
    }

    const sl2 = fake({ searchHashes: hashes(25) })
    await run(sl2.sources, { limit: 25 })
    expect(chunks(sl2.calls).map(c => c.length)).toEqual([10, 10, 5])

    const sl10 = fake({ searchHashes: hashes(100) })
    await run(sl10.sources, { limit: 100 })
    expect(chunks(sl10.calls)).toHaveLength(10)

    const sl11 = fake({ searchHashes: hashes(50) })
    const eleven = await run(sl11.sources, { limit: 3 })
    expect(chunks(sl11.calls)).toEqual([hashes(3)])
    expect(eleven.hashes).toHaveLength(50)
  })

  test('SL1: chunks are fetched one at a time', async () => {
    let inFlight = 0
    let most = 0
    const fetch = vi.fn(
      async (
        _a: unknown,
        endpoint: string,
        params: Record<string, unknown>,
      ) => {
        if (endpoint === 'search')
          return { data: { id: 'q', result: hashes(25), total: 25 } }
        inFlight += 1
        most = Math.max(most, inFlight)
        await new Promise(resolve => setTimeout(resolve, 1))
        inFlight -= 1
        return { data: { result: (params.hashes as string[]).map(result) } }
      },
    )
    await run({ fetch } as unknown as Trade2Sources)
    expect(most).toBe(1)
  })

  test.each([
    ['securable', true],
    ['available', false],
    ['any', false],
  ] as const)(
    'SL3: instantBuyout is true only for status securable (%s)',
    async (option, expected) => {
      const { sources } = fake()
      expect((await run(sources, { body: body(option) })).instantBuyout).toBe(
        expected,
      )
    },
  )

  test('SL4: no results means no fetch', async () => {
    const { sources, count } = fake({ searchHashes: [], total: 0 })
    const out = await run(sources)
    expect(out).toMatchObject({ total: 0, listings: [] })
    expect(count('fetch')).toBe(0)
  })

  test('SL5: delisted results are dropped, site order kept', async () => {
    const delisted = new Set(['h1', 'h3'])
    const { sources } = fake({
      searchHashes: hashes(6),
      fetchResult: h => (delisted.has(h) ? null : result(h)),
    })
    const out = await fetchTrade2Listings(sources, {
      queryId: 'q',
      hashes: hashes(6),
    })
    expect(out.map(l => l.id)).toEqual(['h0', 'h2', 'h4', 'h5'])
  })

  test('SL6: every result delisted gives no listings and keeps total', async () => {
    const { sources } = fake({
      searchHashes: hashes(5),
      total: 40,
      fetchResult: () => null,
    })
    const out = await run(sources)
    expect(out).toMatchObject({ total: 40, listings: [] })
  })

  test('SL7: a failed second chunk fails the call', async () => {
    const error = new RateLimitWaitError('trade2', undefined, 1, 1, '429')
    const { sources } = fake({
      searchHashes: hashes(20),
      failFetch: n => (n === 2 ? error : undefined),
    })
    await expect(run(sources)).rejects.toBe(error)
  })

  test('SL8: a failed first chunk never asks for the second', async () => {
    const { sources, count } = fake({
      searchHashes: hashes(20),
      failFetch: n => (n === 1 ? schemaError('fetch') : undefined),
    })
    await expect(run(sources)).rejects.toBeInstanceOf(SourceSchemaError)
    expect(count('fetch')).toBe(1)
  })

  test.each([0, 101, 1.5])(
    'SL9: limit %s is refused before any request',
    async limit => {
      const { sources, calls } = fake()
      await expect(run(sources, { limit })).rejects.toBeInstanceOf(z.ZodError)
      expect(calls).toHaveLength(0)
    },
  )

  test('SL12: a memo hit skips the search and still fetches', async () => {
    const { sources, count } = fake()
    await run(sources, {}, 0)
    const second = await run(sources, {}, 1)
    expect(second.cache).toBe('hit')
    expect(count('search')).toBe(1)
    expect(count('fetch')).toBe(2)
  })
})
