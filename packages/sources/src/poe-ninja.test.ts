import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultSources } from '@poe2/core'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import * as backfill from './backfill.ts'
import { sourceSettings } from './define.ts'
import { SourceSchemaError } from './errors.ts'
import { fetchSource } from './fetch.ts'
import { fixturePath } from './fixtures.ts'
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

type Stored = { snapshot: { responses: { body: string }[] } }[]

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

async function withBody(edit: (rows: unknown[]) => unknown): Promise<string> {
  const stored = JSON.parse(
    await readFile(fixturePath(FIXTURE), 'utf8'),
  ) as Stored
  const response = stored[0]?.snapshot.responses[0]
  if (response === undefined) throw new Error('the fixture has no response')
  const rows = JSON.parse(
    Buffer.from(response.body, 'base64').toString('utf8'),
  ) as unknown[]
  response.body = Buffer.from(JSON.stringify(edit(rows))).toString('base64')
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
    const edited = await withBody(rows => {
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
      const edited = await withBody(rows => {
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
    const edited = await withBody(() => [])
    const error = await fetchSource(
      await replay(edited),
      poeNinja,
      'leagues',
      {},
    ).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(SourceSchemaError)
    expect(error).toMatchObject({ issues: [{ path: [] }] })
  })

  test('poe-ninja settings are 1 request per 2 s and a 5 min TTL', () => {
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
