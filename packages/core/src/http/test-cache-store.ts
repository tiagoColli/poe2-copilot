import { expect, test } from 'vitest'
import type {
  HttpCacheEntry,
  HttpCacheKey,
  HttpCacheStore,
} from './cache-store.ts'

function copy(entry: HttpCacheEntry): HttpCacheEntry {
  return {
    ...entry,
    headers: structuredClone(entry.headers),
    body: Buffer.from(entry.body),
    fetchedAt: new Date(entry.fetchedAt),
    staleAt: new Date(entry.staleAt),
    deleteAt: new Date(entry.deleteAt),
  }
}

export function createMemoryHttpCacheStore(): HttpCacheStore & {
  size(): number
} {
  const entries = new Map<string, HttpCacheEntry>()
  const id = (key: HttpCacheKey) =>
    `${key.source}\u0000${key.method}\u0000${key.url}`
  return {
    get(key, now) {
      const entry = entries.get(id(key))
      if (entry === undefined) return Promise.resolve(undefined)
      if (entry.deleteAt.getTime() <= now.getTime()) {
        entries.delete(id(key))
        return Promise.resolve(undefined)
      }
      return Promise.resolve(copy(entry))
    },
    put(key, entry) {
      entries.set(id(key), copy(entry))
      return Promise.resolve()
    },
    size: () => entries.size,
  }
}

export type StoreRunner = (
  fn: (store: HttpCacheStore) => Promise<void>,
) => Promise<void>

const K: HttpCacheKey = {
  source: 'poe-ninja',
  method: 'GET',
  url: 'https://h.test/a?x=1',
}
const FETCHED = Date.UTC(2026, 0, 1)
const S = FETCHED + 300_000
const D = S + 3_600_000

function sample(overrides: Partial<HttpCacheEntry> = {}): HttpCacheEntry {
  return {
    status: 200,
    headers: { 'content-type': 'application/json', etag: '"v1"' },
    body: Buffer.from('{"a":1}'),
    etag: '"v1"',
    lastModified: 'Thu, 01 Jan 2026 00:00:00 GMT',
    fetchedAt: new Date(FETCHED),
    staleAt: new Date(S),
    deleteAt: new Date(D),
    ...overrides,
  }
}

const before = (ms: number) => new Date(ms - 1)

export function httpCacheStoreContract(run: StoreRunner): void {
  test('C1 get on an empty store returns nothing', () =>
    run(async store => {
      expect(await store.get(K, new Date(FETCHED))).toBeUndefined()
    }))

  test('C2 put then get returns the same entry', () =>
    run(async store => {
      const entry = sample()
      await store.put(K, entry)
      expect(await store.get(K, new Date(FETCHED))).toEqual(entry)
    }))

  test('C3 the last put wins', () =>
    run(async store => {
      for (const body of ['a', 'b', 'c']) {
        await store.put(K, sample({ body: Buffer.from(body) }))
      }
      const got = await store.get(K, new Date(FETCHED))
      expect(got?.body.toString()).toBe('c')
    }))

  test('C4 keys differing only in source, method or url are separate entries', () =>
    run(async store => {
      const keys: [HttpCacheKey, string][] = [
        [K, 'ninja'],
        [{ ...K, source: 'poe2scout' }, 'scout'],
        [{ ...K, method: 'HEAD' }, 'head'],
        [{ ...K, url: 'https://h.test/a?x=2' }, 'other url'],
      ]
      for (const [key, body] of keys) {
        await store.put(key, sample({ body: Buffer.from(body) }))
      }
      for (const [key, body] of keys) {
        const got = await store.get(key, new Date(FETCHED))
        expect(got?.body.toString()).toBe(body)
      }
    }))

  test('C5 get at or after deleteAt returns nothing and removes the entry', () =>
    run(async store => {
      await store.put(K, sample())
      expect(await store.get(K, new Date(D))).toBeUndefined()
      expect(await store.get(K, new Date(D - 10_000))).toBeUndefined()
    }))

  test('C6 get between staleAt and deleteAt returns the stale entry', () =>
    run(async store => {
      const entry = sample()
      await store.put(K, entry)
      expect(await store.get(K, new Date(S + 1))).toEqual(entry)
      expect(await store.get(K, before(D))).toEqual(entry)
    }))

  test('C9 an empty body round-trips', () =>
    run(async store => {
      await store.put(K, sample({ body: Buffer.alloc(0) }))
      const got = await store.get(K, new Date(FETCHED))
      expect(Buffer.isBuffer(got?.body)).toBe(true)
      expect(got?.body.byteLength).toBe(0)
    }))

  test('C10 binary bytes round-trip unchanged', () =>
    run(async store => {
      const body = Buffer.from([0x00, 0xff, 0xfe, 0x80])
      await store.put(K, sample({ body }))
      const got = await store.get(K, new Date(FETCHED))
      expect(Buffer.isBuffer(got?.body)).toBe(true)
      expect([...(got?.body ?? [])]).toEqual([0x00, 0xff, 0xfe, 0x80])
    }))

  test('C11 multi-value headers round-trip', () =>
    run(async store => {
      const headers = {
        link: ['<a>', '<b>'],
        'content-type': 'application/json',
      }
      await store.put(K, sample({ headers }))
      const got = await store.get(K, new Date(FETCHED))
      expect(got?.headers).toEqual(headers)
    }))

  test('an entry without validators round-trips nulls', () =>
    run(async store => {
      const entry = sample({
        etag: null,
        lastModified: null,
        deleteAt: new Date(S),
      })
      await store.put(K, entry)
      expect(await store.get(K, new Date(FETCHED))).toEqual(entry)
    }))
}
