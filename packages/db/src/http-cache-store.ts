import type { HttpCacheKey, HttpCacheStore } from '@poe2/core'
import { and, eq, gt, lte } from 'drizzle-orm'
import type { Db } from './client.ts'
import { httpCache } from './schema/index.ts'

function byKey(key: HttpCacheKey) {
  return and(
    eq(httpCache.source, key.source),
    eq(httpCache.method, key.method),
    eq(httpCache.url, key.url),
  )
}

export function createHttpCacheStore(db: Db): HttpCacheStore {
  return {
    async get(key, now) {
      await db
        .delete(httpCache)
        .where(and(byKey(key), lte(httpCache.deleteAt, now)))
      const [row] = await db
        .select()
        .from(httpCache)
        .where(and(byKey(key), gt(httpCache.deleteAt, now)))
      if (row === undefined) return undefined
      return {
        status: row.status,
        headers: row.headers,
        body: row.body,
        etag: row.etag,
        lastModified: row.lastModified,
        fetchedAt: row.fetchedAt,
        staleAt: row.staleAt,
        deleteAt: row.deleteAt,
      }
    },
    async put(key, entry) {
      const values = {
        status: entry.status,
        headers: entry.headers,
        body: entry.body,
        etag: entry.etag,
        lastModified: entry.lastModified,
        fetchedAt: entry.fetchedAt,
        staleAt: entry.staleAt,
        deleteAt: entry.deleteAt,
      }
      await db
        .insert(httpCache)
        .values({ ...key, ...values })
        .onConflictDoUpdate({
          target: [httpCache.source, httpCache.method, httpCache.url],
          set: values,
        })
    },
  }
}

export async function purgeExpiredHttpCache(
  db: Db,
  now: Date = new Date(),
): Promise<number> {
  const deleted = await db
    .delete(httpCache)
    .where(lte(httpCache.deleteAt, now))
    .returning({ id: httpCache.id })
  return deleted.length
}
