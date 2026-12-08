import {
  createHttpClient,
  createLogger,
  loadDatabaseConfig,
  loadEnvFile,
} from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { createHttpCacheStore, httpCache, type Db } from '@poe2/db'
import { createTestDb, withRollback } from '@poe2/db/testing'
import { eq, sql } from 'drizzle-orm'
import { MockAgent } from 'undici'
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'
import { sourceSettings } from './define.ts'
import { fetchExchangeHour, ggg, lastCompleteHour } from './ggg.ts'
import { createSources } from './sources.ts'
import {
  DIVINE,
  EXALTED,
  fullSizeHour,
  hourBody,
  rawMarket,
} from './test-ggg-hour.ts'

vi.setConfig({ testTimeout: 30_000 })

loadEnvFile(process.env)
const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

afterAll(async () => {
  await handle.close()
})

const ORIGIN = 'https://web.poecdn.com'
const T0 = Date.parse('2026-12-07T23:30:00Z')
const HOUR = lastCompleteHour(new Date(T0))
const URL_OF_HOUR = `${ORIGIN}/api/currency-exchange/poe2/${String(HOUR)}`
const LEAGUES = ['Standard', 'Rise of the Abyssal']
const SEED = Buffer.from(
  hourBody(
    [
      rawMarket('Standard'),
      rawMarket('Rise of the Abyssal', [EXALTED, DIVINE]),
      rawMarket('Standard', [
        EXALTED,
        'Metadata/Items/Currency/CurrencyRerollRare',
      ]),
    ],
    HOUR + 3600,
  ),
)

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

function sourcesOn(tx: Db) {
  const http = createHttpClient<'ggg'>({
    config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30000 },
    logger: createLogger(
      { level: 'info', nodeEnv: 'test', secrets: {} },
      capture().stream,
    ),
    sources: sourceSettings([ggg]),
    dispatcher: agent,
    clock: { now: () => t, sleep: async () => {} },
    cache: { store: createHttpCacheStore(tx), storeTimeoutMs: 10_000 },
  })
  return createSources(http)
}

function serve(body: Buffer) {
  agent
    .get(ORIGIN)
    .intercept({
      path: `/api/currency-exchange/poe2/${String(HOUR)}`,
      method: 'GET',
    })
    .reply(200, () => {
      dispatches += 1
      return body.toString('utf8')
    })
}

const read = (sources: ReturnType<typeof sourcesOn>) =>
  fetchExchangeHour(sources, { hour: HOUR, leagues: LEAGUES }, { now: () => t })

async function rowOf(tx: Db) {
  const [row] = await tx
    .select({
      bytes: sql<number>`octet_length(${httpCache.body})`,
      fetchedAt: httpCache.fetchedAt,
      staleAt: httpCache.staleAt,
      deleteAt: httpCache.deleteAt,
      etag: httpCache.etag,
      lastModified: httpCache.lastModified,
    })
    .from(httpCache)
    .where(eq(httpCache.url, URL_OF_HOUR))
  return row
}

describe('a full-size GGG hour through the Postgres cache', () => {
  test('a 1,900-market hour is validated and its row stored in http_cache, then read back as a hit', () =>
    withRollback(db, async tx => {
      await tx.delete(httpCache).where(eq(httpCache.url, URL_OF_HOUR))
      const body = fullSizeHour(SEED)
      serve(body)
      const sources = sourcesOn(tx)
      const first = await read(sources)
      expect(first).toMatchObject({ status: 'published', cache: 'miss' })
      if (first.status !== 'published') throw new Error('not published')
      expect(first.markets).toHaveLength(1900)
      expect(Number((await rowOf(tx))?.bytes)).toBe(body.byteLength)
      t += 60_000
      const second = await read(sources)
      expect(second).toMatchObject({ status: 'published', cache: 'hit' })
      if (second.status !== 'published') throw new Error('not published')
      expect(second.markets).toHaveLength(1900)
      expect(dispatches).toBe(1)
    }))

  test('the row is fresh for 1 h, has no validators, and is dropped when stale', () =>
    withRollback(db, async tx => {
      await tx.delete(httpCache).where(eq(httpCache.url, URL_OF_HOUR))
      serve(fullSizeHour(SEED))
      await read(sourcesOn(tx))
      const row = await rowOf(tx)
      if (row === undefined) throw new Error('no http_cache row')
      expect(row.staleAt.getTime() - row.fetchedAt.getTime()).toBe(3_600_000)
      expect(row.etag).toBeNull()
      expect(row.lastModified).toBeNull()
      expect(row.deleteAt).toEqual(row.staleAt)
    }))
})
