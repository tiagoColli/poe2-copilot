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
