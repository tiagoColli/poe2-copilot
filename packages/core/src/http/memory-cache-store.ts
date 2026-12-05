import { LRUCache } from 'lru-cache'
import type {
  HttpCacheEntry,
  HttpCacheKey,
  HttpCacheStore,
} from './cache-store.ts'

export const DEFAULT_MEMORY_CACHE_BYTES = 64 * 1024 * 1024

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

/** lru-cache refuses a size of 0, so an empty entry counts as one byte. */
function entryBytes(entry: HttpCacheEntry): number {
  let bytes = entry.body.byteLength
  for (const [name, value] of Object.entries(entry.headers)) {
    bytes += Buffer.byteLength(name)
    for (const each of [value].flat()) bytes += Buffer.byteLength(each)
  }
  return Math.max(1, bytes)
}

/**
 * Keeps entries in this process, up to `maxBytes` of bodies and headers. Over
 * the limit, the least recently used entries are dropped.
 */
export function createMemoryHttpCacheStore({
  maxBytes = DEFAULT_MEMORY_CACHE_BYTES,
}: { maxBytes?: number } = {}): HttpCacheStore & { size(): number } {
  if (!(Number.isSafeInteger(maxBytes) && maxBytes > 0)) {
    throw new Error('memory http cache: maxBytes must be a positive integer')
  }
  const entries = new LRUCache<string, HttpCacheEntry>({
    maxSize: maxBytes,
    sizeCalculation: entryBytes,
  })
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
