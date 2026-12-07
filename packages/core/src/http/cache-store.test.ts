import { describe, expect, test } from 'vitest'
import type { HttpCacheEntry, HttpCacheKey } from './cache-store.ts'
import {
  createMemoryHttpCacheStore,
  DEFAULT_MEMORY_CACHE_BYTES,
} from './memory-cache-store.ts'
import { httpCacheStoreContract } from './test-cache-contract.ts'

const NOW = new Date(0)

function key(name: string): HttpCacheKey {
  return { source: 's', method: 'GET', url: `https://h.test/${name}` }
}

function entry(
  bodyBytes: number,
  overrides: Partial<HttpCacheEntry> = {},
): HttpCacheEntry {
  return {
    status: 200,
    headers: {},
    body: Buffer.alloc(bodyBytes, 'a'),
    etag: null,
    lastModified: null,
    fetchedAt: new Date(0),
    staleAt: new Date(1000),
    deleteAt: new Date(1000),
    ...overrides,
  }
}

describe('memory HTTP cache store', () => {
  httpCacheStoreContract(async fn => {
    await fn(createMemoryHttpCacheStore())
  })

  test('copies entries on the way in and out', async () => {
    const store = createMemoryHttpCacheStore()
    const body = Buffer.from('abc')
    await store.put(key('a'), entry(0, { body }))
    body.write('x')
    const got = await store.get(key('a'), NOW)
    got?.body.write('y')
    expect((await store.get(key('a'), NOW))?.body.toString()).toBe('abc')
  })

  test('headers and dates are copied on the way in and out', async () => {
    const store = createMemoryHttpCacheStore()
    const put = entry(1, { headers: { etag: 'v1', link: ['a', 'b'] } })
    await store.put(key('a'), put)
    put.headers.etag = 'changed'
    put.fetchedAt.setTime(7)
    put.staleAt.setTime(7)
    put.deleteAt.setTime(7)
    const got = await store.get(key('a'), NOW)
    if (got === undefined) throw new Error('expected an entry')
    got.headers.etag = 'changed'
    ;(got.headers.link as string[]).push('c')
    got.fetchedAt.setTime(8)
    got.staleAt.setTime(8)
    got.deleteAt.setTime(8)
    expect(await store.get(key('a'), NOW)).toMatchObject({
      headers: { etag: 'v1', link: ['a', 'b'] },
      fetchedAt: new Date(0),
      staleAt: new Date(1000),
      deleteAt: new Date(1000),
    })
  })

  test('entries over the byte limit drop the least recently used', async () => {
    const store = createMemoryHttpCacheStore({ maxBytes: 100 })
    await store.put(key('a'), entry(60))
    await store.put(key('b'), entry(60))
    expect(await store.get(key('a'), NOW)).toBeUndefined()
    expect((await store.get(key('b'), NOW))?.body.byteLength).toBe(60)
    expect(store.size()).toBe(1)
  })

  test('a read makes an entry the most recently used', async () => {
    const store = createMemoryHttpCacheStore({ maxBytes: 130 })
    await store.put(key('a'), entry(60))
    await store.put(key('b'), entry(60))
    await store.get(key('a'), NOW)
    await store.put(key('c'), entry(60))
    expect(await store.get(key('b'), NOW)).toBeUndefined()
    expect(await store.get(key('a'), NOW)).toBeDefined()
    expect(await store.get(key('c'), NOW)).toBeDefined()
  })

  test('an entry larger than the limit is not stored and removes the old one', async () => {
    const store = createMemoryHttpCacheStore({ maxBytes: 100 })
    await store.put(key('a'), entry(40))
    await store.put(key('a'), entry(200))
    expect(await store.get(key('a'), NOW)).toBeUndefined()
    expect(store.size()).toBe(0)
  })

  test('an empty body with no headers is stored', async () => {
    const store = createMemoryHttpCacheStore()
    await store.put(key('a'), entry(0))
    const got = await store.get(key('a'), NOW)
    expect(got?.body.byteLength).toBe(0)
    expect(store.size()).toBe(1)
  })

  test('header names and values count toward the limit', async () => {
    const store = createMemoryHttpCacheStore({ maxBytes: 100 })
    const headers = {
      'x-pad': 'h'.repeat(30),
      link: ['l'.repeat(11), 'm'.repeat(10)],
    }
    await store.put(key('a'), entry(10, { headers }))
    await store.put(key('b'), entry(10, { headers }))
    expect(await store.get(key('a'), NOW)).toBeUndefined()
    expect(await store.get(key('b'), NOW)).toBeDefined()
  })

  test.each([
    ['a header name', { ['n'.repeat(45)]: 'v' }],
    ['the second value of a header', { l: ['a', 'b'.repeat(44)] }],
  ])('%s counts toward the limit', async (_name, headers) => {
    const store = createMemoryHttpCacheStore({ maxBytes: 100 })
    await store.put(key('a'), entry(10, { headers }))
    await store.put(key('b'), entry(10, { headers }))
    expect(await store.get(key('a'), NOW)).toBeUndefined()
    expect(await store.get(key('b'), NOW)).toBeDefined()
  })

  test('an entry read at or after deleteAt is removed', async () => {
    const store = createMemoryHttpCacheStore()
    await store.put(key('a'), entry(1))
    await store.put(key('b'), entry(1, { deleteAt: new Date(5000) }))
    expect(store.size()).toBe(2)
    expect(await store.get(key('a'), new Date(1000))).toBeUndefined()
    expect(store.size()).toBe(1)
  })

  test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'maxBytes %s is refused',
    maxBytes => {
      expect(() => createMemoryHttpCacheStore({ maxBytes })).toThrow(
        'maxBytes must be a positive integer',
      )
    },
  )

  test('the default limit is 64 MiB and holds the largest entry the client stores', async () => {
    expect(DEFAULT_MEMORY_CACHE_BYTES).toBe(64 * 1024 * 1024)
    const store = createMemoryHttpCacheStore()
    await store.put(key('a'), entry(5 * 1024 * 1024))
    expect((await store.get(key('a'), NOW))?.body.byteLength).toBe(
      5 * 1024 * 1024,
    )
  })
})
