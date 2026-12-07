import {
  createHttpClient,
  createLogger,
  RateLimitWaitError,
  type HttpClient,
} from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { MockAgent } from 'undici'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { adapters } from './adapters.ts'
import {
  backfillAdapters,
  EXCHANGE_TYPES,
  poe2scoutBackfill,
  poeNinjaBackfill,
  UNIQUE_TYPES,
  type BackfillSourceName,
} from './backfill.ts'
import { sourceSettings, type SourceEndpoints } from './define.ts'
import { fetchRaw } from './fetch.ts'
import * as index from './index.ts'

function urlOf(endpoints: SourceEndpoints, name: string, params: unknown) {
  const endpoint = endpoints[name]
  if (endpoint === undefined) throw new Error(`no endpoint ${name}`)
  return endpoint.url(endpoint.params.parse(params))
}

const LEAGUE = 'HC Runes of Aldur'

const everyUrl: [string, string, string][] = [
  ['poe-ninja', 'leagues', urlOf(poeNinjaBackfill.endpoints, 'leagues', {})],
  [
    'poe-ninja',
    'exchange-overview',
    urlOf(poeNinjaBackfill.endpoints, 'exchange-overview', {
      league: LEAGUE,
      type: 'Currency',
    }),
  ],
  [
    'poe-ninja',
    'exchange-details',
    urlOf(poeNinjaBackfill.endpoints, 'exchange-details', {
      league: LEAGUE,
      type: 'Currency',
      id: 'divine-orb',
    }),
  ],
  [
    'poe-ninja',
    'unique-overview',
    urlOf(poeNinjaBackfill.endpoints, 'unique-overview', {
      league: LEAGUE,
      type: 'UniqueWeapons',
    }),
  ],
  [
    'poe-ninja',
    'unique-history',
    urlOf(poeNinjaBackfill.endpoints, 'unique-history', {
      league: LEAGUE,
      type: 'UniqueWeapons',
      id: '753',
    }),
  ],
  ['poe2scout', 'leagues', urlOf(poe2scoutBackfill.endpoints, 'leagues', {})],
  [
    'poe2scout',
    'items',
    urlOf(poe2scoutBackfill.endpoints, 'items', { league: LEAGUE }),
  ],
  [
    'poe2scout',
    'daily-history',
    urlOf(poe2scoutBackfill.endpoints, 'daily-history', {
      league: LEAGUE,
      itemId: 291,
      endDate: '2026-10-30',
    }),
  ],
]

describe('backfill adapters', () => {
  test('the variants are named poe-ninja and poe2scout', () => {
    expect(poeNinjaBackfill.name).toBe('poe-ninja')
    expect(poe2scoutBackfill.name).toBe('poe2scout')
  })

  test('both variants allow 1 request per 2 s and cache nothing', () => {
    const settings = sourceSettings(backfillAdapters)
    for (const name of ['poe-ninja', 'poe2scout'] as const) {
      expect(settings[name].rules).toEqual([
        { hits: 1, periodS: 2, restrictS: 0 },
      ])
      expect(settings[name].cacheTtlMs).toBe(0)
      expect(settings[name].endpointCacheTtlMs).toBeUndefined()
    }
  })

  test('both variants wait up to 15 min for the limiter', () => {
    const settings = sourceSettings(backfillAdapters)
    expect(settings['poe-ninja'].maxWaitMs).toBe(900_000)
    expect(settings.poe2scout.maxWaitMs).toBe(900_000)
  })

  test('an exchange details url encodes the league and carries type and id', () => {
    expect(
      urlOf(poeNinjaBackfill.endpoints, 'exchange-details', {
        league: 'HC Runes of Aldur',
        type: 'Currency',
        id: 'divine-orb',
      }),
    ).toBe(
      'https://poe.ninja/poe2/api/economy/exchange/current/details?league=HC%20Runes%20of%20Aldur&type=Currency&id=divine-orb',
    )
  })

  test('a unique history url uses the stash item history route', () => {
    expect(
      urlOf(poeNinjaBackfill.endpoints, 'unique-history', {
        league: 'Forbidden Rites',
        type: 'UniqueWeapons',
        id: '753',
      }),
    ).toBe(
      'https://poe.ninja/poe2/api/economy/stash/current/item/history?league=Forbidden%20Rites&type=UniqueWeapons&id=753',
    )
  })

  test('a daily history url asks 400 days, with endDate only when given', () => {
    const base = 'https://api.poe2scout.com/poe2/Leagues/Runes%20of%20Aldur'
    expect(
      urlOf(poe2scoutBackfill.endpoints, 'daily-history', {
        league: 'Runes of Aldur',
        itemId: 291,
      }),
    ).toBe(`${base}/Items/291/DailyStatsHistory?dayCount=400`)
    expect(
      urlOf(poe2scoutBackfill.endpoints, 'daily-history', {
        league: 'Runes of Aldur',
        itemId: 291,
        endDate: '2026-10-30',
      }),
    ).toBe(
      `${base}/Items/291/DailyStatsHistory?dayCount=400&endDate=2026-10-30`,
    )
  })

  test('an items url encodes the league as a path part', () => {
    expect(
      urlOf(poe2scoutBackfill.endpoints, 'items', {
        league: 'Runes of Aldur/../x',
      }),
    ).toBe(
      'https://api.poe2scout.com/poe2/Leagues/Runes%20of%20Aldur%2F..%2Fx/Items',
    )
  })

  test('a daily history endDate that is not YYYY-MM-DD is refused', () => {
    expect(() =>
      urlOf(poe2scoutBackfill.endpoints, 'daily-history', {
        league: 'X',
        itemId: 1,
        endDate: '2026-10-30&dayCount=1',
      }),
    ).toThrow()
  })

  test('a type outside the lists is refused', () => {
    expect(() =>
      urlOf(poeNinjaBackfill.endpoints, 'exchange-overview', {
        league: 'X',
        type: 'UniqueWeapons',
      }),
    ).toThrow()
  })

  test('there are 14 exchange types and 9 unique types, all distinct', () => {
    expect(new Set(EXCHANGE_TYPES).size).toBe(14)
    expect(new Set(UNIQUE_TYPES).size).toBe(9)
    expect([...UNIQUE_TYPES].sort()).toEqual([
      'PrecursorTablets',
      'UniqueAccessories',
      'UniqueArmours',
      'UniqueCharms',
      'UniqueFlasks',
      'UniqueJewels',
      'UniqueSanctumRelics',
      'UniqueTablets',
      'UniqueWeapons',
    ])
  })

  test("the server adapter list holds poe2scout and poe-ninja's three endpoints, and no backfill variant", () => {
    const ninja = adapters.find(adapter => adapter.name === 'poe-ninja')
    expect(Object.keys(ninja?.endpoints ?? {})).toEqual([
      'leagues',
      'exchange-overview',
      'unique-overview',
    ])
    expect(adapters.map(adapter => adapter.name)).toContain('poe2scout')
    expect(adapters).not.toContain(poeNinjaBackfill)
    expect(adapters).not.toContain(poe2scoutBackfill)
  })

  test('@poe2/sources exports neither variant', () => {
    const exported: unknown[] = Object.values(index)
    expect(exported).not.toContain(poeNinjaBackfill)
    expect(exported).not.toContain(poe2scoutBackfill)
    expect(exported).not.toContain(backfillAdapters)
    expect(Object.keys(index)).not.toContain('poeNinjaBackfill')
    expect(Object.keys(index)).not.toContain('backfillAdapters')
  })

  test.each(everyUrl)('%s %s stays inside its origin', (source, _name, url) => {
    const adapter = backfillAdapters.find(each => each.name === source)
    expect(URL.parse(url)?.origin).toBe(adapter?.origin)
  })
})

describe('backfill adapters through the real client', () => {
  let agent: MockAgent
  let http: HttpClient<BackfillSourceName>

  beforeEach(() => {
    vi.useFakeTimers({
      now: 0,
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    })
    agent = new MockAgent()
    agent.disableNetConnect()
    http = createHttpClient<BackfillSourceName>({
      config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30_000 },
      logger: createLogger(
        { level: 'silent', nodeEnv: 'test', secrets: {} },
        capture().stream,
      ),
      sources: sourceSettings(backfillAdapters),
      dispatcher: agent,
      version: '9.9.9',
    })
  })

  afterEach(async () => {
    await agent.close()
    vi.useRealTimers()
  })

  test('after a 429 the next items wait out the block instead of failing', async () => {
    const pool = agent.get('https://api.poe2scout.com')
    const path = (itemId: number) =>
      `/poe2/Leagues/X/Items/${String(itemId)}/DailyStatsHistory?dayCount=400`
    const served: { path: string; at: number }[] = []
    const ok = (itemId: number) => () => {
      served.push({ path: path(itemId), at: Date.now() })
      return '{"DailyStats":[],"HasMore":false}'
    }
    pool.intercept({ path: path(1), method: 'GET' }).reply(429, 'slow down')
    pool.intercept({ path: path(1), method: 'GET' }).reply(200, ok(1))
    pool.intercept({ path: path(2), method: 'GET' }).reply(200, ok(2))
    pool.intercept({ path: path(3), method: 'GET' }).reply(200, ok(3))

    const results: unknown[] = []
    const run = (async () => {
      for (const itemId of [1, 2, 3]) {
        try {
          const response = await fetchRaw(
            http,
            poe2scoutBackfill,
            'daily-history',
            { league: 'X', itemId },
          )
          results.push({ status: response.statusCode, at: Date.now() })
        } catch (error) {
          results.push(error)
        }
      }
    })()
    await vi.advanceTimersByTimeAsync(120_000)
    await run

    expect(results.some(each => each instanceof RateLimitWaitError)).toBe(false)
    expect(results).toHaveLength(3)
    for (const result of results) {
      expect(result).toMatchObject({ status: 200 })
    }
    expect(served[0]?.at).toBeGreaterThanOrEqual(60_000)
    expect(served.map(each => each.path)).toEqual([path(1), path(2), path(3)])
  })
})
