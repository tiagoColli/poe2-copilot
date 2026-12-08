import { loadDatabaseConfig } from '@poe2/core'
import { createHttpCacheStore, httpCache } from '@poe2/db'
import { createTestDb, withRollback } from '@poe2/db/testing'
import { afterAll, describe, expect, test } from 'vitest'
import { jobs } from './index.ts'
import { testJobContext } from './test-context.ts'

const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

const HOUR = 3_600_000

afterAll(async () => {
  await handle.close()
})

function job() {
  const found = jobs.get('purge-http-cache')
  if (found === undefined) throw new Error('purge-http-cache is not listed')
  return found
}

function entry(deleteAt: Date) {
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from('{}'),
    etag: null,
    lastModified: null,
    fetchedAt: new Date(deleteAt.getTime() - HOUR),
    staleAt: deleteAt,
    deleteAt,
  }
}

describe('purge-http-cache against the database', () => {
  test('a row for a URL that is never requested again is gone after the job runs, and a live row stays', () =>
    withRollback(db, async tx => {
      await tx.delete(httpCache)
      const store = createHttpCacheStore(tx)
      const now = Date.now()
      const expired = {
        source: 's',
        method: 'GET',
        url: 'https://h.test/never-again',
      }
      const live = { source: 's', method: 'GET', url: 'https://h.test/live' }
      await store.put(expired, entry(new Date(now - HOUR)))
      await store.put(live, entry(new Date(now + HOUR)))
      const handler = job()
      const result = await handler.handler(
        handler.data.parse({}),
        testJobContext({ db: tx }),
      )
      expect(result).toEqual({ deleted: 1 })
      const rows = await tx.select().from(httpCache)
      expect(rows.map(row => row.url)).toEqual(['https://h.test/live'])
    }))

  test('purge-http-cache on an empty table deletes nothing', () =>
    withRollback(db, async tx => {
      await tx.delete(httpCache)
      const handler = job()
      expect(
        await handler.handler(
          handler.data.parse({}),
          testJobContext({ db: tx }),
        ),
      ).toEqual({ deleted: 0 })
    }))
})
