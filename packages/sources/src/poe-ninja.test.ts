import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createHttpClient,
  createLogger,
  defaultSources,
  type HttpClient,
} from '@poe2/core'
import { createMemoryHttpCacheStore } from '@poe2/core/http-cache-testing'
import { MockAgent } from 'undici'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import * as backfill from './backfill.ts'
import { adapters } from './index.ts'
import { sourceSettings, type SourceEndpoint } from './define.ts'
import { SourceSchemaError } from './errors.ts'
import { fetchSource, type SourceHttp } from './fetch.ts'
import { currentLeague, fixturePath, NOT_A_LEAGUE } from './fixtures.ts'
import {
  EXCHANGE_TYPES,
  exchangeOverviewResponse,
  poeNinja,
  UNIQUE_TYPES,
  uniqueOverviewResponse,
} from './poe-ninja.ts'
import { replayClient, type ReplayClient } from './test-replay.ts'

const FIXTURE = 'poe-ninja/leagues.json'
const FIVE_MINUTES = 300_000

let dir: string
let open: ReplayClient<'poe-ninja'>[]

beforeEach(async () => {
  vi.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  dir = await mkdtemp(join(tmpdir(), 'poe2-ninja-'))
  open = []
})

afterEach(async () => {
  for (const client of open) await client.close()
  await rm(dir, { recursive: true, force: true })
  vi.useRealTimers()
})

async function replay(file: string = FIXTURE) {
  const client = await replayClient(file, { adapters: [poeNinja] })
  open.push(client)
  return client.http
}

type Snapshot = {
  snapshot: { request: { url: string }; responses: { body: string }[] }
}

async function storedOf(file: string): Promise<Snapshot[]> {
  return JSON.parse(await readFile(fixturePath(file), 'utf8')) as Snapshot[]
}

async function rawBody(file: string): Promise<unknown> {
  const response = (await storedOf(file))[0]?.snapshot.responses[0]
  if (response === undefined) throw new Error('the fixture has no response')
  return JSON.parse(Buffer.from(response.body, 'base64').toString('utf8'))
}

async function withBody(
  file: string,
  edit: (body: unknown) => unknown,
): Promise<string> {
  const stored = await storedOf(file)
  const response = stored[0]?.snapshot.responses[0]
  if (response === undefined) throw new Error('the fixture has no response')
  const body: unknown = JSON.parse(
    Buffer.from(response.body, 'base64').toString('utf8'),
  )
  response.body = Buffer.from(JSON.stringify(edit(body))).toString('base64')
  const target = join(dir, 'edited.json')
  await writeFile(target, JSON.stringify(stored))
  return target
}

describe('poe.ninja leagues', () => {
  test('the recorded leagues response replays as a list of { id, name }', async () => {
    const result = await fetchSource(await replay(), poeNinja, 'leagues', {})
    expect(result.cache).toBe('miss')
    expect(result.data.length).toBeGreaterThanOrEqual(1)
    for (const league of result.data) {
      expect(Object.keys(league).sort()).toEqual(['id', 'name'])
      expect(league.id).not.toBe('')
      expect(league.name).not.toBe('')
    }
  })

  test('a second call inside 5 minutes is a hit', async () => {
    const http = await replay()
    const first = await fetchSource(http, poeNinja, 'leagues', {})
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES - 1)
    const second = await fetchSource(http, poeNinja, 'leagues', {})
    expect(second).toEqual({ ...first, cache: 'hit' })
  })

  test('a call after 5 minutes replays the recording as a miss', async () => {
    const http = await replay()
    const first = await fetchSource(http, poeNinja, 'leagues', {})
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES + 1)
    const late = await fetchSource(http, poeNinja, 'leagues', {})
    expect(late.cache).toBe('miss')
    expect(late.data).toEqual(first.data)
  })

  test('renaming name in the recorded response throws SourceSchemaError at [0].name', async () => {
    const edited = await withBody(FIXTURE, rows => {
      const [first, ...rest] = rows as { id: string; name: string }[]
      return [{ id: first?.id, nme: first?.name }, ...rest]
    })
    const error = await fetchSource(
      await replay(edited),
      poeNinja,
      'leagues',
      {},
    ).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(SourceSchemaError)
    expect(error).toMatchObject({
      source: 'poe-ninja',
      endpoint: 'leagues',
      issues: [{ path: [0, 'name'] }],
      issueCount: 1,
    })
  })

  test.each(['id', 'name'] as const)(
    'an empty %s in the recorded response throws SourceSchemaError',
    async key => {
      const edited = await withBody(FIXTURE, rows => {
        const [first, ...rest] = rows as { id: string; name: string }[]
        return [{ ...first, [key]: '' }, ...rest]
      })
      const error = await fetchSource(
        await replay(edited),
        poeNinja,
        'leagues',
        {},
      ).catch((thrown: unknown) => thrown)
      expect(error).toBeInstanceOf(SourceSchemaError)
      expect(error).toMatchObject({ issues: [{ path: [0, key] }] })
    },
  )

  test('an empty recorded list throws SourceSchemaError', async () => {
    const edited = await withBody(FIXTURE, () => [])
    const error = await fetchSource(
      await replay(edited),
      poeNinja,
      'leagues',
      {},
    ).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(SourceSchemaError)
    expect(error).toMatchObject({ issues: [{ path: [] }] })
  })

  test('poe-ninja settings are 1 request per 2 s and a 5 min TTL, with no endpoint override', () => {
    for (const endpoint of Object.values(poeNinja.endpoints)) {
      expect(endpoint.cacheTtlMs).toBeUndefined()
    }
    expect(sourceSettings([poeNinja])).toEqual({
      'poe-ninja': {
        origin: 'https://poe.ninja',
        rules: [{ hits: 1, periodS: 2, restrictS: 0 }],
        cacheTtlMs: FIVE_MINUTES,
      },
    })
    expect(poeNinja.endpoints.leagues.url({})).toBe(
      'https://poe.ninja/poe2/api/economy/leagues',
    )
    expect(Object.keys(defaultSources)).not.toContain('poe-ninja')
  })
})

describe('poe.ninja type lists', () => {
  test("the backfill's type lists are the adapter's lists", () => {
    expect(backfill.EXCHANGE_TYPES).toBe(EXCHANGE_TYPES)
    expect(backfill.UNIQUE_TYPES).toBe(UNIQUE_TYPES)
  })
})

function issuePaths(
  schema: {
    safeParse: (body: unknown) => {
      error?: { issues: { path: PropertyKey[] }[] } | undefined
    }
  },
  body: unknown,
) {
  const result = schema.safeParse(body)
  if (result.error === undefined) throw new Error('the body parsed')
  return result.error.issues.map(issue => issue.path)
}

const sparkline = { totalChange: 4.5, data: [1, null, 2, null, null, 3, 4] }

function exchangeLine(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    primaryValue: 0.5,
    volumePrimaryValue: 120,
    maxVolumeCurrency: 'exalted',
    maxVolumeRate: 186,
    sparkline,
    ...extra,
  }
}

function exchangeItem(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `${id} name`,
    category: 'Currency',
    detailsId: `${id}-details`,
    ...extra,
  }
}

const exchangeCore = {
  primary: 'divine',
  secondary: 'chaos',
  rates: { exalted: 372 },
  items: [exchangeItem('divine')],
}

const UNKNOWN_LEAGUE_EXCHANGE = {
  core: { items: [], rates: {}, primary: 'chaos' },
  lines: [],
  items: [],
}

describe('exchange overview schema', () => {
  test('an exchange line is joined to its item: id, name, category, primaryValue, volumePrimaryValue, maxVolumeCurrency, maxVolumeRate, sparkline', () => {
    const parsed = exchangeOverviewResponse.parse({
      core: exchangeCore,
      lines: [exchangeLine('divine'), exchangeLine('exalted')],
      items: [exchangeItem('exalted'), exchangeItem('divine')],
    })
    expect(parsed).toEqual({
      core: { primary: 'divine', secondary: 'chaos', rates: { exalted: 372 } },
      lines: ['divine', 'exalted'].map(id => ({
        id,
        name: `${id} name`,
        category: 'Currency',
        detailsId: `${id}-details`,
        primaryValue: 0.5,
        volumePrimaryValue: 120,
        maxVolumeCurrency: 'exalted',
        maxVolumeRate: 186,
        sparkline,
      })),
    })
  })

  test('an item without detailsId gives a line with no detailsId key', () => {
    const { lines } = exchangeOverviewResponse.parse({
      core: exchangeCore,
      lines: [exchangeLine('a')],
      items: [{ id: 'a', name: 'A', category: 'Currency' }],
    })
    expect(lines[0]).not.toHaveProperty('detailsId')
  })

  test('sparkline nulls are kept as they are', () => {
    const { lines } = exchangeOverviewResponse.parse({
      core: exchangeCore,
      lines: [exchangeLine('a')],
      items: [exchangeItem('a')],
    })
    expect(lines[0]?.sparkline.data).toEqual([1, null, 2, null, null, 3, 4])
  })

  test("a line's category is its item's category, never the overview type", () => {
    const { lines } = exchangeOverviewResponse.parse({
      core: exchangeCore,
      lines: [exchangeLine('vaal')],
      items: [exchangeItem('vaal', { category: 'Vaal' })],
    })
    expect(lines[0]?.category).toBe('Vaal')
  })

  test('the unknown-league answer is { core: null, lines: [] }', () => {
    expect(exchangeOverviewResponse.parse(UNKNOWN_LEAGUE_EXCHANGE)).toEqual({
      core: null,
      lines: [],
    })
  })

  test('a known category with no lines is a typed empty result', () => {
    expect(
      exchangeOverviewResponse.parse({
        core: exchangeCore,
        lines: [],
        items: [],
      }),
    ).toEqual({
      core: { primary: 'divine', secondary: 'chaos', rates: { exalted: 372 } },
      lines: [],
    })
  })

  test('lines with empty rates keep their lines and have core null', () => {
    const parsed = exchangeOverviewResponse.parse({
      core: { ...exchangeCore, rates: {} },
      lines: [exchangeLine('a')],
      items: [exchangeItem('a')],
    })
    expect(parsed.core).toBeNull()
    expect(parsed.lines).toHaveLength(1)
  })

  test('no core key gives core null', () => {
    expect(
      exchangeOverviewResponse.parse({ lines: [], items: [] }).core,
    ).toBeNull()
  })

  test('rates without a primary is a schema issue at core.primary', () => {
    expect(
      issuePaths(exchangeOverviewResponse, {
        core: { rates: { exalted: 372 } },
        lines: [],
        items: [],
      }),
    ).toEqual([['core', 'primary']])
  })

  test('a line whose id has no item is a schema issue at its id', () => {
    const result = exchangeOverviewResponse.safeParse({
      core: exchangeCore,
      lines: [exchangeLine('a'), exchangeLine('lost')],
      items: [exchangeItem('a')],
    })
    expect(result.error?.issues).toMatchObject([
      {
        path: ['lines', 1, 'id'],
        message: expect.stringContaining('no item') as unknown,
      },
    ])
    expect(result.error?.issues[0]?.message).not.toContain('lost')
  })

  test('the first of several items with one id wins', () => {
    const { lines } = exchangeOverviewResponse.parse({
      core: exchangeCore,
      lines: [exchangeLine('a')],
      items: ['Zeta', 'Alpha', 'Mid'].map(name => exchangeItem('a', { name })),
    })
    expect(lines.map(line => line.name)).toEqual(['Zeta'])
  })

  test('an item no line references is not in the result', () => {
    const { lines } = exchangeOverviewResponse.parse({
      core: exchangeCore,
      lines: [exchangeLine('a')],
      items: [exchangeItem('a'), exchangeItem('z')],
    })
    expect(lines.map(line => line.id)).toEqual(['a'])
  })

  test.each([
    ['a string primaryValue', { primaryValue: '3' }, 'primaryValue'],
    [
      'no maxVolumeCurrency',
      { maxVolumeCurrency: undefined },
      'maxVolumeCurrency',
    ],
  ])('%s is a schema issue at that field', (_name, extra, key) => {
    expect(
      issuePaths(exchangeOverviewResponse, {
        core: exchangeCore,
        lines: [exchangeLine('a', extra)],
        items: [exchangeItem('a')],
      }),
    ).toEqual([['lines', 0, key]])
  })

  test('no items key is a schema issue at items', () => {
    expect(
      issuePaths(exchangeOverviewResponse, {
        core: exchangeCore,
        lines: [exchangeLine('a')],
      }),
    ).toEqual([['items']])
  })

  test('extra line keys are dropped', () => {
    const { lines } = exchangeOverviewResponse.parse({
      core: exchangeCore,
      lines: [exchangeLine('a', { image: '/a.png', foo: 1 })],
      items: [exchangeItem('a')],
    })
    expect(lines[0]).not.toHaveProperty('image')
    expect(lines[0]).not.toHaveProperty('foo')
  })

  test('a null rate is a schema issue at that rate', () => {
    expect(
      issuePaths(exchangeOverviewResponse, {
        core: { ...exchangeCore, rates: { exalted: null } },
        lines: [],
        items: [],
      }),
    ).toEqual([['core', 'rates', 'exalted']])
  })
})

const uniqueSparkline = {
  totalChange: -2,
  data: [null, 3, null, 5, 5, null, 6],
}

function uniqueLine(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `Unique ${String(id)}`,
    baseType: 'Precursor Tablet',
    variant: 'Breach',
    category: 'Tablet',
    primaryValue: 2.5,
    listingCount: 40,
    sparkLine: uniqueSparkline,
    ...extra,
  }
}

const uniqueCore = { primary: 'divine', rates: { exalted: 393.2 } }

describe('unique overview schema', () => {
  test('a unique line keeps id, name, baseType, variant, primaryValue, listingCount and its sparkline nulls', () => {
    expect(
      uniqueOverviewResponse.parse({
        core: uniqueCore,
        lines: [uniqueLine(753), uniqueLine(754)],
      }),
    ).toEqual({
      core: uniqueCore,
      lines: [753, 754].map(id => ({
        id,
        name: `Unique ${String(id)}`,
        baseType: 'Precursor Tablet',
        variant: 'Breach',
        category: 'Tablet',
        primaryValue: 2.5,
        listingCount: 40,
        sparkline: uniqueSparkline,
      })),
    })
  })

  test.each([
    ['no variant', { variant: undefined }, ['variant']],
    [
      'a null variant and baseType',
      { variant: null, baseType: null },
      ['variant', 'baseType'],
    ],
    ['no category', { category: undefined }, ['category']],
  ])('%s leaves the key out of the line', (_name, extra, absent) => {
    const { lines } = uniqueOverviewResponse.parse({
      core: uniqueCore,
      lines: [uniqueLine(1, extra)],
    })
    for (const key of absent) expect(lines[0]).not.toHaveProperty(key)
  })

  test('a unique answer with no core is { core: null, lines: [] }', () => {
    expect(uniqueOverviewResponse.parse({ lines: [] })).toEqual({
      core: null,
      lines: [],
    })
  })

  test('a known category with no lines is a typed empty result', () => {
    expect(
      uniqueOverviewResponse.parse({
        core: { primary: 'divine', rates: {} },
        lines: [],
      }),
    ).toEqual({ core: null, lines: [] })
  })

  test('lines with empty rates keep their lines and have core null', () => {
    const parsed = uniqueOverviewResponse.parse({
      core: { primary: 'divine', rates: {} },
      lines: [uniqueLine(1)],
    })
    expect(parsed.core).toBeNull()
    expect(parsed.lines).toHaveLength(1)
  })

  test.each([
    ['a string id', { id: '753' }, 'id'],
    ['no listingCount', { listingCount: undefined }, 'listingCount'],
    ['no sparkLine', { sparkLine: undefined }, 'sparkLine'],
  ])('%s is a schema issue at that field', (_name, extra, key) => {
    expect(
      issuePaths(uniqueOverviewResponse, {
        core: uniqueCore,
        lines: [uniqueLine(1, extra)],
      }),
    ).toEqual([['lines', 0, key]])
  })

  test('a sparkline of nulls only is kept', () => {
    const allNull = { totalChange: 0, data: Array<null>(7).fill(null) }
    const { lines } = uniqueOverviewResponse.parse({
      core: uniqueCore,
      lines: [uniqueLine(1, { sparkLine: allNull })],
    })
    expect(lines[0]?.sparkline).toEqual(allNull)
  })

  test('modifiers, icon and flavourText are dropped', () => {
    const { lines } = uniqueOverviewResponse.parse({
      core: uniqueCore,
      lines: [
        uniqueLine(1, { modifiers: [], icon: '/i.png', flavourText: 'x' }),
      ],
    })
    for (const key of ['modifiers', 'icon', 'flavourText']) {
      expect(lines[0]).not.toHaveProperty(key)
    }
  })

  test('an items key in the body is ignored', () => {
    expect(
      uniqueOverviewResponse.parse({
        core: uniqueCore,
        lines: [],
        items: [{ id: 'x' }],
      }),
    ).toEqual({ core: uniqueCore, lines: [] })
  })

  test('two lines with one id are both kept in source order', () => {
    const { lines } = uniqueOverviewResponse.parse({
      core: uniqueCore,
      lines: [
        uniqueLine(1, { variant: 'a' }),
        uniqueLine(2),
        uniqueLine(1, { variant: 'b' }),
      ],
    })
    expect(lines.map(line => [line.id, line.variant])).toEqual([
      [1, 'a'],
      [2, 'Breach'],
      [1, 'b'],
    ])
  })
})

const OVERVIEWS = ['exchange-overview', 'unique-overview'] as const
const ALLOWED_PATHS = [
  '/poe2/api/economy/leagues',
  '/poe2/api/economy/exchange/current/overview',
  '/poe2/api/economy/stash/current/item/overview',
]

function overviewUrls(): string[] {
  return [
    poeNinja.endpoints.leagues.url({}),
    ...EXCHANGE_TYPES.map(type =>
      poeNinja.endpoints['exchange-overview'].url({ league: 'L', type }),
    ),
    ...UNIQUE_TYPES.map(type =>
      poeNinja.endpoints['unique-overview'].url({ league: 'L', type }),
    ),
  ]
}

describe('poe.ninja endpoints', () => {
  test('poe-ninja has exactly the leagues, exchange-overview and unique-overview endpoints, each with params, url and a response schema', () => {
    expect(Object.keys(poeNinja.endpoints)).toEqual(['leagues', ...OVERVIEWS])
    for (const endpoint of Object.values(poeNinja.endpoints)) {
      expect(endpoint.params).toBeInstanceOf(z.ZodType)
      expect(endpoint).toHaveProperty('url', expect.any(Function))
      expect(endpoint.response).toBeInstanceOf(z.ZodType)
    }
  })

  test('the adapters list that @poe2/sources exports holds poeNinja with its three endpoints', () => {
    expect(adapters).toContain(poeNinja)
    const listed = adapters.find(adapter => adapter.name === 'poe-ninja')
    expect(Object.keys(listed?.endpoints ?? {})).toEqual([
      'leagues',
      ...OVERVIEWS,
    ])
  })

  test('the exchange overview URL carries the league and the type', () => {
    expect(
      poeNinja.endpoints['exchange-overview'].url({
        league: 'Some League',
        type: 'Currency',
      }),
    ).toBe(
      'https://poe.ninja/poe2/api/economy/exchange/current/overview?league=Some%20League&type=Currency',
    )
  })

  test('the unique overview URL encodes the league', () => {
    expect(
      poeNinja.endpoints['unique-overview'].url({
        league: 'A&B #1?',
        type: 'PrecursorTablets',
      }),
    ).toBe(
      'https://poe.ninja/poe2/api/economy/stash/current/item/overview?league=A%26B%20%231%3F&type=PrecursorTablets',
    )
  })

  test.each([
    ...EXCHANGE_TYPES.map(type => ['exchange-overview', type] as const),
    ...UNIQUE_TYPES.map(type => ['unique-overview', type] as const),
  ])(
    'every type of both lists builds a URL on its overview path (%s %s)',
    (endpoint, type) => {
      const definition: SourceEndpoint = poeNinja.endpoints[endpoint]
      const url = new URL(
        definition.url(definition.params.parse({ league: 'L', type })),
      )
      expect(url.origin).toBe('https://poe.ninja')
      expect(url.pathname).toBe(
        endpoint === 'exchange-overview'
          ? '/poe2/api/economy/exchange/current/overview'
          : '/poe2/api/economy/stash/current/item/overview',
      )
      expect(url.searchParams.get('type')).toBe(type)
      expect(url.searchParams.get('league')).toBe('L')
    },
  )

  test('every URL the adapter can build is one of the three allowed paths on poe.ninja', () => {
    const urls = overviewUrls()
    expect(urls).toHaveLength(1 + 14 + 9)
    for (const text of urls) {
      const url = new URL(text)
      expect(url.origin).toBe('https://poe.ninja')
      expect(ALLOWED_PATHS).toContain(url.pathname)
      for (const banned of [
        'details',
        'history',
        'search',
        'index-state',
        'builds',
      ]) {
        expect(text).not.toContain(banned)
      }
    }
  })

  function noNetwork() {
    const getCached = vi.fn()
    const request = vi.fn()
    const http: SourceHttp<'poe-ninja'> = { getCached, request }
    return { http, getCached, request }
  }

  test.each(
    OVERVIEWS.flatMap(endpoint =>
      ['Nope', 'currency', 'UniqueWeapon'].map(
        type => [endpoint, type] as const,
      ),
    ),
  )(
    'an unknown type throws a ZodError and sends nothing (%s %s)',
    async (endpoint, type) => {
      const { http, getCached, request } = noNetwork()
      const error = await fetchSource(http, poeNinja, endpoint, {
        league: 'L',
        type,
      } as never).catch((thrown: unknown) => thrown)
      expect(error).toBeInstanceOf(z.ZodError)
      expect(getCached).not.toHaveBeenCalled()
      expect(request).not.toHaveBeenCalled()
    },
  )

  test.each(OVERVIEWS)(
    'an empty league throws a ZodError and sends nothing (%s)',
    async endpoint => {
      const { http, getCached } = noNetwork()
      const type =
        endpoint === 'exchange-overview' ? 'Currency' : 'UniqueJewels'
      const error = await fetchSource(http, poeNinja, endpoint, {
        league: '',
        type,
      } as never).catch((thrown: unknown) => thrown)
      expect(error).toBeInstanceOf(z.ZodError)
      expect(getCached).not.toHaveBeenCalled()
    },
  )

  test('both overviews are GET endpoints', () => {
    for (const endpoint of OVERVIEWS) {
      expect(poeNinja.endpoints[endpoint].method).toBeUndefined()
    }
  })
})

const CURRENCY = 'poe-ninja/exchange-currency.json'
const TABLETS = 'poe-ninja/unique-precursor-tablets.json'
const UNKNOWN_LEAGUE = 'poe-ninja/exchange-unknown-league.json'

type RawLine = Record<string, unknown>
type RawOverview = {
  core?: Record<string, unknown>
  lines: RawLine[]
  items?: RawLine[]
}

async function recordedLeagues(): Promise<{ id: string; name: string }[]> {
  const result = await fetchSource(await replay(), poeNinja, 'leagues', {})
  return result.data
}

async function recordedLeague(): Promise<string> {
  return currentLeague(await recordedLeagues())
}

function renameOnFirstLine(from: string, to: string) {
  return (body: unknown) => {
    const page = body as RawOverview
    const [first, ...rest] = page.lines
    if (first === undefined) throw new Error('the fixture has no line')
    const { [from]: value, ...others } = first
    return { ...page, lines: [{ ...others, [to]: value }, ...rest] }
  }
}

describe('poe.ninja recorded overviews', () => {
  test('the recorded leagues replay in the order of the response body', async () => {
    const body = (await rawBody(FIXTURE)) as { id: string; name: string }[]
    expect(await recordedLeagues()).toEqual(
      body.map(({ id, name }) => ({ id, name })),
    )
  })

  test('the recorded Currency overview replays as joined lines and a core with primary and rates', async () => {
    const league = await recordedLeague()
    const result = await fetchSource(
      await replay(CURRENCY),
      poeNinja,
      'exchange-overview',
      { league, type: 'Currency' },
    )
    expect(result.cache).toBe('miss')
    expect(result.data.core?.primary).toEqual(expect.any(String))
    expect(Object.keys(result.data.core?.rates ?? {}).length).toBeGreaterThan(0)
    for (const line of result.data.lines) {
      expect(line).toEqual(
        expect.objectContaining({
          id: expect.any(String) as unknown,
          name: expect.any(String) as unknown,
          category: expect.any(String) as unknown,
          primaryValue: expect.any(Number) as unknown,
          volumePrimaryValue: expect.any(Number) as unknown,
          maxVolumeCurrency: expect.any(String) as unknown,
          maxVolumeRate: expect.any(Number) as unknown,
          sparkline: expect.objectContaining({
            totalChange: expect.any(Number) as unknown,
            data: expect.any(Array) as unknown,
          }) as unknown,
        }),
      )
    }
  })

  test('the Currency and PrecursorTablets fixtures hold at least one line', async () => {
    for (const file of [CURRENCY, TABLETS]) {
      const body = (await rawBody(file)) as RawOverview
      expect(body.lines.length).toBeGreaterThanOrEqual(1)
    }
  })

  test('the recorded PrecursorTablets overview replays with variant on every line', async () => {
    const league = await recordedLeague()
    const { data } = await fetchSource(
      await replay(TABLETS),
      poeNinja,
      'unique-overview',
      { league, type: 'PrecursorTablets' },
    )
    expect(data.lines.length).toBeGreaterThanOrEqual(1)
    for (const line of data.lines) {
      expect(line.variant).toEqual(expect.any(String))
      expect(Number.isInteger(line.id)).toBe(true)
      expect(line.listingCount).toEqual(expect.any(Number))
      expect(Array.isArray(line.sparkline.data)).toBe(true)
    }
  })

  test('a renamed primaryValue in the recorded Currency overview throws SourceSchemaError at lines.0.primaryValue', async () => {
    const league = await recordedLeague()
    const edited = await withBody(
      CURRENCY,
      renameOnFirstLine('primaryValue', 'primaryVal'),
    )
    const error = await fetchSource(
      await replay(edited),
      poeNinja,
      'exchange-overview',
      { league, type: 'Currency' },
    ).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(SourceSchemaError)
    expect(error).toMatchObject({
      source: 'poe-ninja',
      endpoint: 'exchange-overview',
      issues: [{ path: ['lines', 0, 'primaryValue'] }],
    })
  })

  test('the recorded unknown-league answer replays as { core: null, lines: [] }', async () => {
    const { data } = await fetchSource(
      await replay(UNKNOWN_LEAGUE),
      poeNinja,
      'exchange-overview',
      { league: NOT_A_LEAGUE, type: 'Currency' },
    )
    expect(data).toEqual({ core: null, lines: [] })
  })

  test('every committed poe-ninja overview holds at most 3 lines, and exchange items only for those lines', async () => {
    for (const file of [CURRENCY, TABLETS]) {
      const body = (await rawBody(file)) as RawOverview
      expect(body.lines.length).toBeLessThanOrEqual(3)
    }
    const currency = (await rawBody(CURRENCY)) as RawOverview
    const lineIds = new Set(currency.lines.map(line => line.id))
    for (const item of currency.items ?? []) {
      expect(lineIds).toContain(item.id)
    }
  })

  test('every committed poe-ninja fixture body is at most 10 kB', async () => {
    const files = await readdir(fixturePath('poe-ninja'))
    expect(files.length).toBeGreaterThanOrEqual(4)
    for (const file of files) {
      const stored = await storedOf(`poe-ninja/${file}`)
      for (const { snapshot } of stored) {
        for (const response of snapshot.responses) {
          expect(
            Buffer.from(response.body, 'base64').length,
            file,
          ).toBeLessThanOrEqual(10_000)
        }
      }
    }
  })

  test('a renamed listingCount in the recorded PrecursorTablets overview throws SourceSchemaError', async () => {
    const league = await recordedLeague()
    const edited = await withBody(
      TABLETS,
      renameOnFirstLine('listingCount', 'listings'),
    )
    const error = await fetchSource(
      await replay(edited),
      poeNinja,
      'unique-overview',
      { league, type: 'PrecursorTablets' },
    ).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(SourceSchemaError)
    expect(error).toMatchObject({
      endpoint: 'unique-overview',
      issues: [{ path: ['lines', 0, 'listingCount'] }],
    })
  })

  test('an empty recorded category replays as { core: null, lines: [] }', async () => {
    const league = await recordedLeague()
    const edited = await withBody(TABLETS, body => {
      const page = body as RawOverview
      return { core: { ...page.core, rates: {} }, lines: [] }
    })
    const { data } = await fetchSource(
      await replay(edited),
      poeNinja,
      'unique-overview',
      { league, type: 'PrecursorTablets' },
    )
    expect(data).toEqual({ core: null, lines: [] })
  })

  test("the recorded overviews were fetched for the first league's name", async () => {
    const league = await recordedLeague()
    for (const file of [CURRENCY, TABLETS]) {
      const url = new URL((await storedOf(file))[0]?.snapshot.request.url ?? '')
      expect(url.searchParams.get('league')).toBe(league)
    }
  })

  test("no league name of the recorded leagues list appears in the adapter's source files", async () => {
    const names = (await recordedLeagues()).flatMap(({ id, name }) => [
      id,
      name,
    ])
    expect(names.length).toBeGreaterThan(0)
    for (const file of [
      'poe-ninja.ts',
      'fixtures.ts',
      'record.ts',
      'index.ts',
      'poe-ninja.test.ts',
      'fixtures.test.ts',
      'record.test.ts',
    ]) {
      const text = await readFile(join(import.meta.dirname, file), 'utf8')
      for (const name of names) expect(text).not.toContain(name)
    }
  })

  test('NOT_A_LEAGUE is not a recorded league', async () => {
    const names = (await recordedLeagues()).flatMap(({ id, name }) => [
      id,
      name,
    ])
    expect(names).not.toContain(NOT_A_LEAGUE)
  })

  test('a PrecursorTablets overview with no variant replays with no variant', async () => {
    const league = await recordedLeague()
    const edited = await withBody(TABLETS, body => {
      const page = body as RawOverview
      return {
        ...page,
        lines: page.lines.map(line => {
          const copy = { ...line }
          delete copy.variant
          return copy
        }),
      }
    })
    const { data } = await fetchSource(
      await replay(edited),
      poeNinja,
      'unique-overview',
      { league, type: 'PrecursorTablets' },
    )
    expect(data.lines.length).toBeGreaterThan(0)
    for (const line of data.lines) expect(line).not.toHaveProperty('variant')
  })
})

const CONTACT = 'policy-check@example.com'
const NINJA = 'https://poe.ninja'
const EXCHANGE_PATH = '/poe2/api/economy/exchange/current/overview'
const UNIQUE_PATH = '/poe2/api/economy/stash/current/item/overview'
const EXCHANGE_BODY = {
  core: exchangeCore,
  lines: [exchangeLine('a')],
  items: [exchangeItem('a')],
}

describe('poe.ninja usage policy', () => {
  let agent: MockAgent
  let http: HttpClient<'poe-ninja'>
  let dispatched: { path: string; at: number; inm: string; userAgent: string }[]

  beforeEach(() => {
    agent = new MockAgent()
    agent.disableNetConnect()
    dispatched = []
    http = createHttpClient<'poe-ninja'>({
      config: { HTTP_CONTACT: CONTACT, HTTP_MAX_WAIT_MS: 30000 },
      logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
      sources: sourceSettings([poeNinja]),
      dispatcher: agent,
      cache: { store: createMemoryHttpCacheStore() },
    })
  })

  afterEach(async () => {
    await agent.close()
  })

  function header(headers: unknown, name: string): string {
    const pairs: unknown[] = Array.isArray(headers)
      ? headers
      : Object.entries(headers ?? {}).flat()
    const at = pairs.findIndex(
      (each, index) => index % 2 === 0 && String(each).toLowerCase() === name,
    )
    return at === -1 ? '' : String(pairs[at + 1])
  }

  function reply(
    path: string,
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ) {
    agent
      .get(NINJA)
      .intercept({ path: url => url.startsWith(path), method: 'GET' })
      .reply(
        status,
        opts => {
          dispatched.push({
            path: opts.path,
            at: Date.now(),
            inm: header(opts.headers, 'if-none-match'),
            userAgent: header(opts.headers, 'user-agent'),
          })
          return status === 304 ? '' : JSON.stringify(body)
        },
        { headers },
      )
  }

  const currency = { league: 'L', type: 'Currency' } as const

  test('an overview read again inside 5 minutes is a hit with no request', async () => {
    reply(EXCHANGE_PATH, 200, EXCHANGE_BODY)
    const first = await fetchSource(
      http,
      poeNinja,
      'exchange-overview',
      currency,
    )
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES - 1)
    const second = await fetchSource(
      http,
      poeNinja,
      'exchange-overview',
      currency,
    )
    expect(first.cache).toBe('miss')
    expect(second.cache).toBe('hit')
    expect(dispatched).toHaveLength(1)
  })

  test('a stale overview is revalidated with If-None-Match, twice in a row', async () => {
    reply(EXCHANGE_PATH, 200, EXCHANGE_BODY, {
      etag: 'W/"a"',
      'cache-control': 'public, max-age=1800',
    })
    const first = await fetchSource(
      http,
      poeNinja,
      'exchange-overview',
      currency,
    )
    const later = []
    for (let round = 0; round < 2; round += 1) {
      reply(EXCHANGE_PATH, 304, '')
      await vi.advanceTimersByTimeAsync(FIVE_MINUTES + 1)
      later.push(
        await fetchSource(http, poeNinja, 'exchange-overview', currency),
      )
    }
    expect(dispatched.map(each => each.inm)).toEqual(['', 'W/"a"', 'W/"a"'])
    for (const result of later) {
      expect(result.cache).toBe('revalidated')
      expect(result.data).toEqual(first.data)
    }
  })

  test('a stale overview with no etag is fetched again as a miss', async () => {
    reply(EXCHANGE_PATH, 200, EXCHANGE_BODY)
    await fetchSource(http, poeNinja, 'exchange-overview', currency)
    reply(EXCHANGE_PATH, 200, EXCHANGE_BODY)
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES + 1)
    const late = await fetchSource(
      http,
      poeNinja,
      'exchange-overview',
      currency,
    )
    expect(late.cache).toBe('miss')
    expect(dispatched.map(each => each.inm)).toEqual(['', ''])
  })

  test('an overview request carries the contact User-Agent', async () => {
    reply(UNIQUE_PATH, 200, { lines: [] })
    await fetchSource(http, poeNinja, 'unique-overview', {
      league: 'L',
      type: 'UniqueJewels',
    })
    expect(dispatched[0]?.userAgent).toContain(CONTACT)
  })

  test('three overview calls at once start 2000 ms apart', async () => {
    reply(EXCHANGE_PATH, 200, EXCHANGE_BODY)
    reply(EXCHANGE_PATH, 200, EXCHANGE_BODY)
    reply(UNIQUE_PATH, 200, { lines: [] })
    const calls = Promise.all([
      fetchSource(http, poeNinja, 'exchange-overview', currency),
      fetchSource(http, poeNinja, 'exchange-overview', {
        league: 'L',
        type: 'Fragments',
      }),
      fetchSource(http, poeNinja, 'unique-overview', {
        league: 'L',
        type: 'UniqueJewels',
      }),
    ])
    await vi.advanceTimersByTimeAsync(4000)
    await calls
    expect(dispatched.map(each => each.at)).toEqual([0, 2000, 4000])
  })

  test('an overview and the leagues list share one limiter', async () => {
    reply(EXCHANGE_PATH, 200, EXCHANGE_BODY)
    reply('/poe2/api/economy/leagues', 200, [{ id: 'L', name: 'L' }])
    const calls = Promise.all([
      fetchSource(http, poeNinja, 'exchange-overview', currency),
      fetchSource(http, poeNinja, 'leagues', {}),
    ])
    await vi.advanceTimersByTimeAsync(2000)
    await calls
    expect(dispatched.map(each => each.at)).toEqual([0, 2000])
  })
})
