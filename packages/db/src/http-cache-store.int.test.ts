import {
  createHttpClient,
  createLogger,
  type HttpCacheEntry,
  type SourceSettings,
} from '@poe2/core'
import { httpCacheStoreContract } from '@poe2/core/http-cache-testing'
import { capture } from '@poe2/core/testing'
import { eq, sql } from 'drizzle-orm'
import { MockAgent } from 'undici'
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { Db } from './client.ts'
import {
  createHttpCacheStore,
  purgeExpiredHttpCache,
} from './http-cache-store.ts'
import { httpCache } from './schema/index.ts'
import { testConfig } from './test-databases.ts'
import { createTestDb, withRollback } from './testing.ts'

const handle = createTestDb(testConfig())
const { db } = handle

afterAll(async () => {
  await handle.close()
})

const ORIGIN = 'https://h.test'
const TTL = 300_000
const HOUR = 3_600_000
const T0 = Date.UTC(2026, 0, 1)

function entry(overrides: Partial<HttpCacheEntry> = {}): HttpCacheEntry {
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from('{}'),
    etag: null,
    lastModified: null,
    fetchedAt: new Date(T0),
    staleAt: new Date(T0 + TTL),
    deleteAt: new Date(T0 + TTL),
    ...overrides,
  }
}

async function rows(tx: Db) {
  return tx.select().from(httpCache).orderBy(httpCache.url)
}

describe('Postgres HTTP cache store', () => {
  httpCacheStoreContract(fn =>
    withRollback(db, tx => fn(createHttpCacheStore(tx))),
  )

  test('the body column is a real bytea', async () => {
    const result = await db.execute<{ data_type: string }>(
      sql`select data_type from information_schema.columns
          where table_name = 'http_cache' and column_name = 'body'`,
    )
    expect(result.rows).toEqual([{ data_type: 'bytea' }])
  })
})

describe('purgeExpiredHttpCache', () => {
  const now = new Date(T0 + HOUR)

  test('P1 deletes rows at or before now, keeps later ones, returns the count', () =>
    withRollback(db, async tx => {
      const store = createHttpCacheStore(tx)
      for (const [path, offset] of [
        ['/before', -1000],
        ['/at', 0],
        ['/after', 1000],
      ] as const) {
        await store.put(
          { source: 's', method: 'GET', url: `${ORIGIN}${path}` },
          entry({ deleteAt: new Date(now.getTime() + offset) }),
        )
      }
      expect(await purgeExpiredHttpCache(tx, now)).toBe(2)
      expect((await rows(tx)).map(r => r.url)).toEqual([`${ORIGIN}/after`])
    }))

  test('P2 an empty table returns 0', () =>
    withRollback(db, async tx => {
      await tx.delete(httpCache)
      expect(await purgeExpiredHttpCache(tx, now)).toBe(0)
    }))

  test('P3 a fresh row survives the on-read delete', () =>
    withRollback(db, async tx => {
      const store = createHttpCacheStore(tx)
      const key = { source: 's', method: 'GET', url: `${ORIGIN}/fresh` }
      await store.put(key, entry({ deleteAt: new Date(T0 + HOUR) }))
      expect(await store.get(key, new Date(T0))).toBeDefined()
      expect(await rows(tx)).toHaveLength(1)
    }))
})

describe('end to end through the HTTP client', () => {
  const sources = {
    loose: {
      rules: [{ hits: 100, periodS: 1, restrictS: 0 }],
      cacheTtlMs: TTL,
    },
  } satisfies Record<string, SourceSettings>
  const url = `${ORIGIN}/data?league=Standard`
  let agent: MockAgent
  let t: number
  let dispatches: number

  beforeEach(() => {
    agent = new MockAgent()
    agent.disableNetConnect()
    t = T0
    dispatches = 0
  })

  afterEach(async () => {
    await agent.close()
  })

  function client(tx: Db) {
    return createHttpClient<keyof typeof sources>({
      config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30000 },
      logger: createLogger(
        { level: 'info', nodeEnv: 'test', secrets: {} },
        capture().stream,
      ),
      sources,
      dispatcher: agent,
      clock: { now: () => t, sleep: async () => {} },
      cache: { store: createHttpCacheStore(tx), storeTimeoutMs: 10_000 },
    })
  }

  function reply(status: number, headers: Record<string, string> = {}) {
    agent
      .get(ORIGIN)
      .intercept({ path: '/data?league=Standard', method: 'GET' })
      .reply(
        status,
        () => {
          dispatches += 1
          return status === 304 ? '' : 'payload'
        },
        { headers },
      )
  }

  test('E1 a second getCached through the real client is a hit served from the http_cache table (1 dispatch, 1 row)', () =>
    withRollback(db, async tx => {
      await tx.delete(httpCache)
      const http = client(tx)
      reply(200, { etag: '"v1"' })
      expect((await http.getCached('loose', url)).cache).toBe('miss')
      t += 1000
      const second = await http.getCached('loose', url)
      expect(second.cache).toBe('hit')
      expect(second.body.toString()).toBe('payload')
      expect(second.fetchedAt).toEqual(new Date(T0))
      expect(dispatches).toBe(1)
      const count = await tx.execute<{ count: string }>(
        sql`select count(*) from http_cache`,
      )
      expect(Number(count.rows[0]?.count)).toBe(1)
    }))

  test('E2 revalidation against Postgres: 304 moves stale_at and delete_at', () =>
    withRollback(db, async tx => {
      const http = client(tx)
      reply(200, { etag: '"v1"' })
      await http.getCached('loose', url)
      t = T0 + TTL
      reply(304)
      const result = await http.getCached('loose', url)
      expect(result.cache).toBe('revalidated')
      expect(result.body.toString()).toBe('payload')
      const [row] = await tx
        .select()
        .from(httpCache)
        .where(eq(httpCache.url, url))
      expect(row?.staleAt).toEqual(new Date(T0 + 2 * TTL))
      expect(row?.deleteAt).toEqual(new Date(T0 + 2 * TTL + HOUR))
    }))

  test('E3 an expired row is gone from http_cache after a getCached read', () =>
    withRollback(db, async tx => {
      const http = client(tx)
      reply(200)
      await http.getCached('loose', url)
      expect(await rows(tx)).toHaveLength(1)
      t = T0 + TTL
      reply(200, { 'cache-control': 'no-store' })
      const result = await http.getCached('loose', url)
      expect(result.cache).toBe('miss')
      expect(dispatches).toBe(2)
      expect(
        await tx.select().from(httpCache).where(eq(httpCache.url, url)),
      ).toEqual([])
    }))
})
