import {
  HttpAuthError,
  RawObjectIoError,
  RawObjectMissingError,
  sha256Hex,
  type Clock,
} from '@poe2/core'
import { rawRegistry, type RawResponse } from '@poe2/sources'
import {
  EXCHANGE_TYPES,
  UNIQUE_TYPES,
  type BackfillSourceName,
} from '@poe2/sources/backfill'
import { describe, expect, test } from 'vitest'
import {
  MAX_DAILY_HISTORY_PAGES,
  runBackfill,
  type BackfillFetch,
} from './run.ts'
import { createMemoryRawStore, type MemoryRawStore } from './test-raw-store.ts'

const RoA = 'Runes of Aldur'
const NOON = Date.UTC(2026, 11, 6, 12)
const CORE = { items: [{ id: 'divine' }], rates: { divine: 0.1 } }
const EMPTY_EXCHANGE = { core: CORE, lines: [], items: [] }
const EMPTY_UNIQUES = { core: { rates: {} }, lines: [] }

type Call = {
  source: BackfillSourceName
  endpoint: string
  params: Record<string, unknown>
  at: number
}

type Answer = unknown

type Served = {
  kind: 'served'
  status: number
  body: unknown
  fetchedAt: number | undefined
}

function served(status: number, body: unknown, fetchedAt?: number): Served {
  return { kind: 'served', status, body, fetchedAt }
}

const isServed = (value: unknown): value is Served =>
  typeof value === 'object' &&
  value !== null &&
  (value as { kind?: unknown }).kind === 'served'

const exchange = (ids: string[]) => ({
  core: CORE,
  lines: ids.map(id => ({ id })),
  items: ids.map(id => ({ id, detailsId: id })),
})
const uniques = (ids: number[]) => ({
  core: { rates: {} },
  lines: ids.map(id => ({ id })),
})
const scoutItems = (ids: number[], category = 'currency') =>
  ids.map(ItemId => ({ ItemId, CategoryApiId: category }))

function testClock(start = NOON) {
  let now = start
  const sleeps: number[] = []
  const clock: Clock = {
    now: () => now,
    sleep(ms) {
      sleeps.push(ms)
      now += ms
      return Promise.resolve()
    },
  }
  return {
    clock,
    sleeps,
    set: (ms: number) => {
      now = ms
    },
  }
}

type World = {
  answers?: Record<string, Answer>
  ninjaLeagues?: string[]
  scoutLeagues?: string[]
  delayMs?: number
}

function keyOf(source: string, endpoint: string, params: object): string {
  const parts = Object.values(params).map(String)
  return [source, endpoint, ...parts].join('|')
}

function fakeFetch(clockOf: () => number, world: World = {}) {
  const calls: Call[] = []
  const inFlight: Record<string, number> = { 'poe-ninja': 0, poe2scout: 0 }
  const peaks = { perSource: 0, total: 0 }
  const answers = world.answers ?? {}

  const defaults = (call: Call): unknown => {
    switch (`${call.source}|${call.endpoint}`) {
      case 'poe-ninja|leagues':
        return (world.ninjaLeagues ?? [RoA]).map(id => ({ id, name: id }))
      case 'poe2scout|leagues':
        return (world.scoutLeagues ?? [RoA]).map(Value => ({ Value }))
      case 'poe-ninja|exchange-overview':
        return EMPTY_EXCHANGE
      case 'poe-ninja|unique-overview':
        return EMPTY_UNIQUES
      case 'poe-ninja|exchange-details':
        return { pairs: [] }
      case 'poe-ninja|unique-history':
        return []
      case 'poe2scout|items':
        return scoutItems([1])
      case 'poe2scout|daily-history':
        return { DailyStats: [], HasMore: false }
      default:
        throw new Error(`no default for ${call.source} ${call.endpoint}`)
    }
  }

  const fetch: BackfillFetch = async (source, endpoint, params) => {
    const call = { source, endpoint, params, at: clockOf() }
    calls.push(call)
    inFlight[source] = (inFlight[source] ?? 0) + 1
    const total = Object.values(inFlight).reduce((a, b) => a + b, 0)
    peaks.perSource = Math.max(peaks.perSource, inFlight[source] ?? 0)
    peaks.total = Math.max(peaks.total, total)
    try {
      await new Promise(resolve => setTimeout(resolve, world.delayMs ?? 0))
      const key = keyOf(source, endpoint, params)
      const configured: Answer = Object.hasOwn(answers, key)
        ? answers[key]
        : Object.hasOwn(answers, `${source}|${endpoint}`)
          ? answers[`${source}|${endpoint}`]
          : undefined
      let answer =
        typeof configured === 'function'
          ? (configured as (call: Call) => unknown)(call)
          : configured
      if (answer === undefined) answer = defaults(call)
      if (answer instanceof Error) throw answer
      const reply = isServed(answer) ? answer : served(200, answer)
      const body =
        typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body)
      const response: RawResponse = {
        statusCode: reply.status,
        body: Buffer.from(body),
        contentType: 'application/json',
        fetchedAt: new Date(reply.fetchedAt ?? clockOf()),
      }
      return response
    } finally {
      inFlight[source] = (inFlight[source] ?? 0) - 1
    }
  }
  return { fetch, calls, peaks }
}

function setup(
  world: World = {},
  { store, start }: { store?: MemoryRawStore; start?: number } = {},
) {
  const time = testClock(start)
  const fake = fakeFetch(() => time.clock.now(), world)
  const lines: { fields: Record<string, unknown>; message: string }[] = []
  const memory = store ?? createMemoryRawStore(rawRegistry)
  const run = (leagues: { ninja?: string[]; scout?: string[] }) =>
    runBackfill({
      fetch: fake.fetch,
      store: memory,
      clock: time.clock,
      leagues: { ninja: leagues.ninja ?? [], scout: leagues.scout ?? [] },
      log: {
        info: (fields, message) => {
          lines.push({ fields, message })
        },
      },
      env: {},
    })
  return { ...fake, ...time, store: memory, run, lines }
}

const endpoints = (calls: Call[]) =>
  calls.map(call => `${call.source} ${call.endpoint}`)
const requested = (calls: Call[], endpoint: string) =>
  calls.filter(call => call.endpoint === endpoint)

describe('runBackfill: what it fetches', () => {
  test('fetches all 14 exchange and 9 unique overviews for each poe.ninja league', async () => {
    const t = setup()
    const summary = await t.run({ ninja: [RoA] })
    expect(endpoints(t.calls)[0]).toBe('poe-ninja leagues')
    expect(
      requested(t.calls, 'exchange-overview').map(call => call.params.type),
    ).toEqual([...EXCHANGE_TYPES])
    expect(
      requested(t.calls, 'unique-overview').map(call => call.params.type),
    ).toEqual([...UNIQUE_TYPES])
    expect(t.calls).toHaveLength(1 + 14 + 9)
    expect(summary.exitCode).toBe(0)
  })

  test('fetches details for every detailsId and history for every unique line', async () => {
    const t = setup({
      answers: {
        [`poe-ninja|exchange-overview|${RoA}|Currency`]: exchange([
          'a',
          'b',
          'c',
        ]),
        [`poe-ninja|unique-overview|${RoA}|UniqueWeapons`]: uniques([1, 2, 3]),
      },
    })
    await t.run({ ninja: [RoA] })
    expect(requested(t.calls, 'exchange-details').map(c => c.params)).toEqual(
      ['a', 'b', 'c'].map(id => ({ league: RoA, type: 'Currency', id })),
    )
    expect(requested(t.calls, 'unique-history').map(c => c.params)).toEqual(
      ['1', '2', '3'].map(id => ({ league: RoA, type: 'UniqueWeapons', id })),
    )
  })

  test('fetches daily history for every item poe2scout lists', async () => {
    const t = setup({ answers: { 'poe2scout|items': scoutItems([7, 8, 9]) } })
    const summary = await t.run({ scout: [RoA] })
    expect(endpoints(t.calls)).toEqual([
      'poe2scout leagues',
      'poe2scout items',
      'poe2scout daily-history',
      'poe2scout daily-history',
      'poe2scout daily-history',
    ])
    expect(
      requested(t.calls, 'daily-history').map(call => call.params),
    ).toEqual([7, 8, 9].map(itemId => ({ league: RoA, itemId })))
    expect(summary.exitCode).toBe(0)
  })

  test('daily history with more pages follows them back, each its own dataset', async () => {
    const page = (days: string[], more: boolean) => ({
      DailyStats: days.map(Time => ({ Time: `${Time}T00:00:00` })),
      HasMore: more,
    })
    const t = setup({
      answers: {
        'poe2scout|items': scoutItems([291]),
        [`poe2scout|daily-history|${RoA}|291`]: page(['2026-11-01'], true),
        [`poe2scout|daily-history|${RoA}|291|2026-11-01`]: page(
          ['2026-10-01'],
          true,
        ),
        [`poe2scout|daily-history|${RoA}|291|2026-10-01`]: page(
          ['2026-09-01'],
          false,
        ),
      },
    })
    const summary = await t.run({ scout: [RoA] })
    expect(
      requested(t.calls, 'daily-history').map(call => call.params.endDate),
    ).toEqual([undefined, '2026-11-01', '2026-10-01'])
    expect(
      t.store
        .rows()
        .map(row => row.dataset)
        .filter(name => name.startsWith('daily-history')),
    ).toEqual([
      `daily-history:${RoA}:currency:291`,
      `daily-history:${RoA}:currency:291:before-2026-11-01`,
      `daily-history:${RoA}:currency:291:before-2026-10-01`,
    ])
    expect(summary.exitCode).toBe(0)
  })

  test('daily history stops following pages after the page cap', async () => {
    const t = setup({
      answers: {
        'poe2scout|items': scoutItems([291]),
        'poe2scout|daily-history': (call: Call) => {
          const endDate =
            typeof call.params.endDate === 'string'
              ? call.params.endDate
              : '2026-11-01'
          const end = Date.parse(`${endDate}T00:00:00Z`)
          const day = new Date(end - 86_400_000).toISOString().slice(0, 10)
          return {
            DailyStats: [{ Time: `${day}T00:00:00` }],
            HasMore: true,
          }
        },
      },
    })
    const summary = await t.run({ scout: [RoA] })
    expect(requested(t.calls, 'daily-history')).toHaveLength(
      MAX_DAILY_HISTORY_PAGES,
    )
    expect(summary.failures).toEqual([
      expect.objectContaining({
        reason: `more than ${String(MAX_DAILY_HISTORY_PAGES)} pages`,
      }),
    ])
    expect(summary.exitCode).toBe(1)
  })
})

describe('runBackfill: pacing', () => {
  test('never has two requests of one source in flight, and runs the two sources side by side', async () => {
    const t = setup({
      delayMs: 2,
      answers: { 'poe2scout|items': scoutItems([1, 2, 3, 4]) },
    })
    await t.run({ ninja: [RoA], scout: [RoA] })
    expect(t.peaks.perSource).toBe(1)
    expect(t.peaks.total).toBe(2)
  })
})

describe('runBackfill: resume', () => {
  test('a second run makes no request for a stored dataset that parses', async () => {
    const world = {
      answers: {
        [`poe-ninja|exchange-overview|${RoA}|Currency`]: exchange(['a', 'b']),
        'poe2scout|items': scoutItems([1, 2]),
      },
    }
    const first = setup(world)
    await first.run({ ninja: [RoA], scout: [RoA] })
    const second = setup(world, { store: first.store })
    const summary = await second.run({ ninja: [RoA], scout: [RoA] })
    expect(second.calls).toHaveLength(0)
    expect(summary.rows.every(row => row.stored === 0)).toBe(true)
    const already = (source: string) =>
      summary.rows
        .filter(row => row.source === source)
        .reduce((sum, row) => sum + row.already, 0)
    expect(already('poe-ninja')).toBe(1 + 14 + 9 + 2)
    expect(already('poe2scout')).toBe(1 + 1 + 2)
    expect(
      summary.rows.find(
        row => row.source === 'poe-ninja' && row.type === 'Currency',
      ),
    ).toMatchObject({ already: 3 })
    expect(summary.exitCode).toBe(0)
  })

  test('a run stopped after an overview reads its items back from the store', async () => {
    const overview = `poe-ninja|exchange-overview|${RoA}|Currency`
    const first = setup({
      answers: {
        [overview]: exchange(['a', 'b']),
        'poe-ninja|exchange-details': new HttpAuthError(
          'poe-ninja',
          403,
          'https://poe.ninja/x',
        ),
      },
    })
    await first.run({ ninja: [RoA] })
    const second = setup(
      { answers: { [overview]: new Error('must not be asked again') } },
      { store: first.store },
    )
    const summary = await second.run({ ninja: [RoA] })
    expect(requested(second.calls, 'exchange-overview')).toHaveLength(13)
    expect(
      requested(second.calls, 'exchange-details').map(c => c.params.id),
    ).toEqual(['a', 'b'])
    expect(summary.exitCode).toBe(0)
  })

  const distinct = {
    answers: {
      [`poe-ninja|exchange-overview|${RoA}|Runes`]: exchange(['r']),
      [`poe-ninja|unique-overview|${RoA}|UniqueFlasks`]: uniques([5]),
    },
  }

  test('a stored file that is gone is fetched again and stored', async () => {
    const first = setup(distinct)
    await first.run({ ninja: [RoA] })
    const row = first.store
      .rows()
      .find(each => each.dataset === `exchange-overview:${RoA}:Runes`)
    first.store.backend.replace(row?.hash ?? '', Buffer.from('damaged'))
    const second = setup(distinct, { store: first.store })
    const summary = await second.run({ ninja: [RoA] })
    expect(second.calls.map(call => call.params.type)).toEqual(['Runes'])
    expect(summary.rows.find(r => r.type === 'Runes')?.stored).toBe(1)
  })

  test('a stored file that is missing is fetched again', async () => {
    const first = setup(distinct)
    await first.run({ ninja: [RoA] })
    const missing = setup(distinct, { store: first.store })
    const get = missing.store.get.bind(missing.store)
    const hash = first.store
      .rows()
      .find(
        each => each.dataset === `unique-overview:${RoA}:UniqueFlasks`,
      )?.hash
    missing.store.get = asked =>
      asked === hash
        ? Promise.reject(new RawObjectMissingError(asked, 'memory'))
        : get(asked)
    await missing.run({ ninja: [RoA] })
    expect(missing.calls.map(call => call.params.type)).toEqual([
      'UniqueFlasks',
    ])
  })
})

describe('runBackfill: failures', () => {
  test('a 404 is a failure and nothing is stored', async () => {
    const t = setup({
      answers: {
        [`poe-ninja|exchange-overview|${RoA}|Currency`]: exchange(['a']),
        'poe-ninja|exchange-details': served(404, { error: 'nope' }),
      },
    })
    const summary = await t.run({ ninja: [RoA] })
    expect(summary.failures).toEqual([
      {
        source: 'poe-ninja',
        dataset: `exchange-details:${RoA}:Currency:a`,
        reason: 'HTTP 404',
      },
    ])
    expect(
      t.store.rows().some(row => row.dataset.startsWith('exchange-details')),
    ).toBe(false)
    expect(summary.exitCode).toBe(1)
  })

  test('a 200 that does not parse is stored and listed as failed, and fetched again next run', async () => {
    const world = {
      answers: {
        [`poe-ninja|exchange-overview|${RoA}|Currency`]: exchange(['a']),
        'poe-ninja|exchange-details': '<html>challenge</html>',
      },
    }
    const first = setup(world)
    const summary = await first.run({ ninja: [RoA] })
    expect(summary.failures).toEqual([
      {
        source: 'poe-ninja',
        dataset: `exchange-details:${RoA}:Currency:a`,
        reason: 'not JSON',
      },
    ])
    expect(
      first.store
        .rows()
        .filter(row => row.dataset === `exchange-details:${RoA}:Currency:a`),
    ).toHaveLength(1)
    const second = setup(world, { store: first.store })
    await second.run({ ninja: [RoA] })
    expect(endpoints(second.calls)).toEqual(['poe-ninja exchange-details'])
  })

  test('a re-run requests exactly the datasets that failed', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e']
    const flaky = new Set(['b', 'd'])
    const first = setup({
      answers: {
        [`poe-ninja|exchange-overview|${RoA}|Currency`]: exchange(ids),
        'poe-ninja|exchange-details': (call: Call) =>
          flaky.has(String(call.params.id)) ? served(500, 'down') : undefined,
      },
    })
    const firstSummary = await first.run({ ninja: [RoA] })
    expect(firstSummary.failures.map(f => f.dataset)).toEqual([
      `exchange-details:${RoA}:Currency:b`,
      `exchange-details:${RoA}:Currency:d`,
    ])
    const second = setup(
      {
        answers: {
          [`poe-ninja|exchange-overview|${RoA}|Currency`]: exchange(ids),
        },
      },
      { store: first.store },
    )
    const summary = await second.run({ ninja: [RoA] })
    expect(second.calls.map(call => call.params.id)).toEqual(['b', 'd'])
    expect(summary.exitCode).toBe(0)
  })

  test('a league the source does not list stops that source after its leagues list', async () => {
    const t = setup({ ninjaLeagues: [RoA, 'Standard'] })
    const summary = await t.run({ ninja: ['Nope'], scout: [RoA] })
    expect(
      t.calls.filter(call => call.source === 'poe-ninja').map(c => c.endpoint),
    ).toEqual(['leagues'])
    expect(summary.stops).toEqual([
      {
        source: 'poe-ninja',
        reason:
          '"Nope" not in the leagues list (known: Runes of Aldur, Standard)',
      },
    ])
    expect(t.calls.filter(call => call.source === 'poe2scout')).not.toEqual([])
    expect(summary.exitCode).toBe(1)
  })

  test('a long leagues list is cut in the stop reason', async () => {
    const many = Array.from({ length: 30 }, (_, i) => `L${String(i)}`)
    const t = setup({ ninjaLeagues: many })
    const summary = await t.run({ ninja: ['Nope'] })
    expect(summary.stops[0]?.reason).toBe(
      `"Nope" not in the leagues list (known: ${many.slice(0, 10).join(', ')} and 20 more)`,
    )
  })

  test('a stored leagues list without the league is fetched once more', async () => {
    const first = setup({ ninjaLeagues: ['Standard'] })
    await first.run({ ninja: ['Standard'] })
    const second = setup(
      { ninjaLeagues: ['Standard', RoA] },
      { store: first.store },
    )
    const summary = await second.run({ ninja: [RoA] })
    expect(requested(second.calls, 'leagues')).toHaveLength(1)
    expect(requested(second.calls, 'exchange-overview')).toHaveLength(14)
    expect(summary.exitCode).toBe(0)
  })

  test('a network error is a failure and the pipeline goes on', async () => {
    const t = setup({
      answers: {
        [`poe-ninja|exchange-overview|${RoA}|Currency`]: exchange(['a', 'b']),
        [`poe-ninja|exchange-details|${RoA}|Currency|a`]: new Error(
          'socket hang up',
        ),
      },
    })
    const summary = await t.run({ ninja: [RoA] })
    expect(summary.failures).toEqual([
      {
        source: 'poe-ninja',
        dataset: `exchange-details:${RoA}:Currency:a`,
        reason: 'socket hang up',
      },
    ])
    expect(requested(t.calls, 'exchange-details')).toHaveLength(2)
    expect(requested(t.calls, 'unique-overview')).toHaveLength(9)
  })

  test('reports the counts of a mixed run', async () => {
    const t = setup({
      answers: {
        [`poe-ninja|exchange-overview|${RoA}|Currency`]: exchange([
          'a',
          'b',
          'c',
        ]),
        [`poe-ninja|exchange-details|${RoA}|Currency|b`]: served(404, ''),
        'poe2scout|items': scoutItems([1, 2]),
        [`poe2scout|daily-history|${RoA}|2`]: 'nope',
      },
    })
    const summary = await t.run({ ninja: [RoA], scout: [RoA] })
    const row = (source: string, type: string) =>
      summary.rows.find(r => r.source === source && r.type === type)
    expect(row('poe-ninja', 'Currency')).toMatchObject({
      stored: 3,
      failed: 1,
    })
    expect(row('poe-ninja', 'Runes')).toMatchObject({ stored: 1, failed: 0 })
    expect(row('poe-ninja', 'leagues')).toMatchObject({
      league: '-',
      stored: 1,
    })
    expect(row('poe2scout', 'items')).toMatchObject({ stored: 1 })
    expect(row('poe2scout', 'currency')).toMatchObject({
      stored: 1,
      failed: 1,
    })
    expect(summary.failures).toHaveLength(2)
  })
})

describe('runBackfill: 00:00 UTC', () => {
  test('a unique history at 23:55 UTC waits 45 min; exchange details do not wait', async () => {
    const start = Date.UTC(2026, 11, 6, 23, 55)
    const t = setup(
      {
        answers: {
          [`poe-ninja|exchange-overview|${RoA}|Currency`]: exchange(['a']),
          [`poe-ninja|unique-overview|${RoA}|UniqueWeapons`]: uniques([1]),
        },
      },
      { start },
    )
    await t.run({ ninja: [RoA] })
    expect(t.sleeps).toEqual([45 * 60_000])
    expect(requested(t.calls, 'exchange-details')[0]?.at).toBe(start)
    expect(requested(t.calls, 'unique-history')[0]?.at).toBe(
      Date.UTC(2026, 11, 7, 0, 40),
    )
  })

  test('a unique history built the day before is not stored, and is fetched again next run', async () => {
    const start = Date.UTC(2026, 11, 7, 0, 41)
    const yesterday = Date.UTC(2026, 11, 6, 23, 59, 59)
    const world = {
      answers: {
        [`poe-ninja|exchange-overview|${RoA}|Currency`]: exchange(['a']),
        [`poe-ninja|unique-overview|${RoA}|UniqueWeapons`]: uniques([1]),
        'poe-ninja|exchange-details': served(200, { pairs: [] }, yesterday),
        'poe-ninja|unique-history': served(200, [], yesterday),
      },
    }
    const first = setup(world, { start })
    const summary = await first.run({ ninja: [RoA] })
    expect(summary.failures).toEqual([
      {
        source: 'poe-ninja',
        dataset: `unique-history:${RoA}:UniqueWeapons:1`,
        reason: 'built before 00:00 UTC (Age 2461 s)',
      },
    ])
    const datasets = first.store.rows().map(row => row.dataset)
    expect(datasets).toContain(`exchange-details:${RoA}:Currency:a`)
    expect(datasets).not.toContain(`unique-history:${RoA}:UniqueWeapons:1`)
    const second = setup(world, { store: first.store, start })
    await second.run({ ninja: [RoA] })
    expect(endpoints(second.calls)).toEqual(['poe-ninja unique-history'])
  })
})

describe('runBackfill: stopping', () => {
  function failingStore(
    method: 'put' | 'latest',
    when: (source: string, dataset: string) => boolean,
  ) {
    const store = createMemoryRawStore(rawRegistry)
    const original = store[method].bind(store) as (
      ...args: unknown[]
    ) => Promise<unknown>
    const replaced = (source: string, dataset: string, ...rest: unknown[]) => {
      if (when(source, dataset)) {
        return Promise.reject(
          new RawObjectIoError('0'.repeat(64), 'memory', 'write', 'ENOSPC'),
        )
      }
      return original(source, dataset, ...rest)
    }
    Object.assign(store, { [method]: replaced })
    return store
  }

  test.each(['put', 'latest'] as const)(
    'a store failure in %s stops both sources before their next request',
    async method => {
      let ninjaOverviews = 0
      let callsAtFailure = -1
      const store = failingStore(method, (source, dataset) => {
        const fail =
          source === 'poe-ninja' &&
          dataset.startsWith('exchange-overview') &&
          ++ninjaOverviews === (method === 'put' ? 3 : 5)
        if (fail) callsAtFailure = t.calls.length
        return fail
      })
      const t = setup(
        {
          delayMs: 1,
          answers: {
            'poe2scout|items': scoutItems(
              Array.from({ length: 50 }, (_, i) => i + 1),
            ),
          },
        },
        { store },
      )
      const summary = await t.run({ ninja: [RoA], scout: [RoA] })
      expect(summary.failures).toHaveLength(1)
      expect(summary.failures[0]?.reason).toMatch(/^store failed: /)
      expect(summary.stops.map(stop => stop.source).sort()).toEqual([
        'poe-ninja',
        'poe2scout',
      ])
      expect(requested(t.calls, 'daily-history').length).toBeLessThan(50)
      expect(requested(t.calls, 'unique-overview')).toHaveLength(0)
      expect(callsAtFailure).toBeGreaterThan(0)
      const scoutInFlight = 1
      expect(t.calls.length).toBeLessThanOrEqual(callsAtFailure + scoutInFlight)
      expect(summary.exitCode).toBe(1)
    },
  )

  test('a 403 stops that source; the other goes on to the end', async () => {
    const t = setup({
      answers: {
        [`poe-ninja|exchange-overview|${RoA}|Fragments`]: new HttpAuthError(
          'poe-ninja',
          403,
          'https://poe.ninja/x',
        ),
        'poe2scout|items': scoutItems([1, 2, 3]),
      },
    })
    const summary = await t.run({ ninja: [RoA], scout: [RoA] })
    expect(
      requested(t.calls, 'exchange-overview').map(call => call.params.type),
    ).toEqual(['Currency', 'Fragments'])
    expect(requested(t.calls, 'daily-history')).toHaveLength(3)
    const notAttempted = summary.rows
      .filter(row => row.source === 'poe-ninja')
      .reduce((sum, row) => sum + row.notAttempted, 0)
    expect(notAttempted).toBe(12 + 9)
    expect(summary.stops.map(stop => stop.source)).toEqual(['poe-ninja'])
    expect(summary.exitCode).toBe(1)
  })

  test('20 failures in a row stop the source after the 20th', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `id${String(i)}`)
    const t = setup({
      answers: {
        [`poe-ninja|exchange-overview|${RoA}|Currency`]: exchange(ids),
        'poe-ninja|exchange-details': served(404, ''),
      },
    })
    const summary = await t.run({ ninja: [RoA] })
    expect(requested(t.calls, 'exchange-details')).toHaveLength(20)
    expect(summary.stops).toEqual([
      { source: 'poe-ninja', reason: '20 failures in a row' },
    ])
    const currency = summary.rows.find(row => row.type === 'Currency')
    expect(currency).toMatchObject({ failed: 20, notAttempted: 10 })
  })

  test('19 failures, a success and 19 more do not stop the source', async () => {
    const ids = Array.from({ length: 39 }, (_, i) => `id${String(i)}`)
    const t = setup({
      answers: {
        [`poe-ninja|exchange-overview|${RoA}|Currency`]: exchange(ids),
        'poe-ninja|exchange-details': (call: Call) =>
          call.params.id === 'id19' ? undefined : served(404, ''),
      },
    })
    const summary = await t.run({ ninja: [RoA] })
    expect(requested(t.calls, 'exchange-details')).toHaveLength(39)
    expect(summary.stops).toEqual([])
    expect(requested(t.calls, 'unique-overview')).toHaveLength(9)
  })
})

describe('runBackfill: progress', () => {
  test('logs when an overview’s children are done and every 100 items', async () => {
    const leagues = ['A', 'B']
    const t = setup({
      scoutLeagues: leagues,
      answers: {
        'poe2scout|items': scoutItems(
          Array.from({ length: 124 }, (_, i) => i + 1),
        ),
      },
    })
    await t.run({ scout: leagues })
    expect(t.calls).toHaveLength(1 + 2 + 248)
    const done = t.lines.filter(l => l.message === 'backfill overview done')
    expect(done.map(line => line.fields)).toEqual(
      leagues.map(league => ({
        source: 'poe2scout',
        league,
        type: 'items',
        stored: 124,
        already: 0,
        failed: 0,
      })),
    )
    const progress = t.lines.filter(l => l.message === 'backfill progress')
    expect(progress.map(line => line.fields)).toEqual([
      { source: 'poe2scout', items: 100, failures: 0 },
      { source: 'poe2scout', items: 200, failures: 0 },
    ])
  })
})

describe('runBackfill: what it stores', () => {
  test('stores each response under its sha256 with the dataset name', async () => {
    const t = setup({
      answers: {
        [`poe-ninja|exchange-overview|${RoA}|Currency`]: exchange(['a']),
      },
    })
    await t.run({ ninja: [RoA] })
    const body = JSON.stringify(exchange(['a']))
    const row = t.store
      .rows()
      .find(each => each.dataset === `exchange-overview:${RoA}:Currency`)
    expect(row?.hash).toBe(sha256Hex(Buffer.from(body)))
    expect((await t.store.get(row?.hash ?? '')).toString()).toBe(body)
  })
})

describe('runBackfill: more failure and stop paths', () => {
  const ioError = () =>
    new RawObjectIoError('0'.repeat(64), 'memory', 'read', 'EIO')

  test('a stored file that cannot be read stops both sources', async () => {
    const first = setup({ answers: { 'poe2scout|items': scoutItems([1]) } })
    await first.run({ ninja: [RoA], scout: [RoA] })
    const store = first.store
    Object.assign(store, { get: () => Promise.reject(ioError()) })
    const second = setup({}, { store })
    const summary = await second.run({ ninja: [RoA], scout: [RoA] })
    expect(second.calls).toHaveLength(0)
    expect(summary.failures).toHaveLength(1)
    expect(summary.failures[0]?.reason).toMatch(/^store failed: /)
    expect(summary.stops.map(stop => stop.source).sort()).toEqual([
      'poe-ninja',
      'poe2scout',
    ])
    expect(summary.exitCode).toBe(1)
  })

  test.each([
    ['a 500', served(500, ''), /^leagues list: HTTP 500$/],
    [
      'an HTML page',
      served(200, '<html>challenge</html>'),
      /^leagues list: not JSON/,
    ],
    ['an empty list', [], /^leagues list: empty list$/],
    [
      'a 403',
      new HttpAuthError('poe-ninja', 403, 'https://poe.ninja/x'),
      /403/,
    ],
  ])(
    'a leagues list that is %s stops that source only',
    async (_name, answer, reason) => {
      const t = setup({
        answers: {
          'poe-ninja|leagues': answer,
          'poe2scout|items': scoutItems([1, 2]),
        },
      })
      const summary = await t.run({ ninja: [RoA], scout: [RoA] })
      expect(
        t.calls
          .filter(call => call.source === 'poe-ninja')
          .map(c => c.endpoint),
      ).toEqual(['leagues'])
      expect(summary.stops).toEqual([
        {
          source: 'poe-ninja',
          reason: expect.stringMatching(reason) as string,
        },
      ])
      expect(requested(t.calls, 'daily-history')).toHaveLength(2)
      expect(summary.exitCode).toBe(1)
    },
  )

  test('an item whose id cannot name a dataset fails alone', async () => {
    const t = setup({
      answers: {
        [`poe-ninja|exchange-overview|${RoA}|Currency`]: exchange([
          'a',
          'b:c',
          'd',
        ]),
      },
    })
    const summary = await t.run({ ninja: [RoA] })
    expect(
      requested(t.calls, 'exchange-details').map(call => call.params.id),
    ).toEqual(['a', 'd'])
    expect(summary.failures).toEqual([
      expect.objectContaining({
        reason: expect.stringMatching(/backfill dataset/) as string,
      }),
    ])
    expect(summary.rows.find(row => row.type === 'Currency')).toMatchObject({
      stored: 3,
      failed: 1,
    })
  })

  test('ids that cannot name a dataset count toward 20 failures in a row', async () => {
    const ids = Array.from({ length: 25 }, (_, i) => `x:${String(i)}`)
    const t = setup({
      answers: {
        [`poe-ninja|exchange-overview|${RoA}|Currency`]: exchange(ids),
      },
    })
    const summary = await t.run({ ninja: [RoA] })
    expect(summary.stops).toEqual([
      { source: 'poe-ninja', reason: '20 failures in a row' },
    ])
    expect(summary.failures[0]?.dataset).toBe(
      `exchange-details:${RoA}:Currency:x:0`,
    )
  })

  test('a store failure while reading the leagues list stops both sources', async () => {
    const store = createMemoryRawStore(rawRegistry)
    const latest = store.latest.bind(store)
    Object.assign(store, {
      latest: (source: string, dataset: string) =>
        source === 'poe-ninja' && dataset === 'leagues'
          ? Promise.reject(ioError())
          : latest(source, dataset),
    })
    const t = setup(
      {
        delayMs: 1,
        answers: {
          'poe2scout|items': scoutItems(
            Array.from({ length: 20 }, (_, i) => i + 1),
          ),
        },
      },
      { store },
    )
    const summary = await t.run({ ninja: [RoA], scout: [RoA] })
    expect(t.calls.filter(call => call.source === 'poe-ninja')).toHaveLength(0)
    expect(requested(t.calls, 'daily-history').length).toBeLessThan(20)
    expect(summary.failures).toEqual([
      expect.objectContaining({ source: 'poe-ninja', dataset: 'leagues' }),
    ])
    expect(summary.stops).toHaveLength(2)
  })

  test('a plain database error from put stops both sources', async () => {
    const store = createMemoryRawStore(rawRegistry)
    const put = store.put.bind(store)
    Object.assign(store, {
      put: (...args: Parameters<typeof put>) =>
        args[1].startsWith('exchange-overview')
          ? Promise.reject(new Error('Connection terminated unexpectedly'))
          : put(...args),
    })
    const t = setup({}, { store })
    const summary = await t.run({ ninja: [RoA], scout: [RoA] })
    expect(requested(t.calls, 'exchange-overview')).toHaveLength(1)
    expect(summary.failures).toEqual([
      expect.objectContaining({
        reason: 'store failed: Connection terminated unexpectedly',
      }),
    ])
    expect(summary.stops).toHaveLength(2)
  })

  test('two store errors in flight at once are recorded once', async () => {
    const store = createMemoryRawStore(rawRegistry)
    const put = store.put.bind(store)
    let failing = 0
    Object.assign(store, {
      put: async (...args: Parameters<typeof put>) => {
        if (args[1] === 'leagues') return put(...args)
        failing += 1
        await new Promise(resolve => setTimeout(resolve, 5))
        throw ioError()
      },
    })
    const t = setup({ delayMs: 1 }, { store })
    const summary = await t.run({ ninja: [RoA], scout: [RoA] })
    expect(failing).toBe(2)
    expect(summary.failures).toHaveLength(1)
    expect(summary.stops).toHaveLength(2)
    const notAttempted = summary.rows.reduce(
      (sum, row) => sum + row.notAttempted,
      0,
    )
    expect(notAttempted).toBeGreaterThan(0)
  })

  test('a unique history waiting for 00:40 UTC is not fetched once the run halts', async () => {
    let sleeping: () => void = () => undefined
    const asleep = new Promise<void>(resolve => {
      sleeping = resolve
    })
    let halt: () => void = () => undefined
    const halted = new Promise<void>(resolve => {
      halt = resolve
    })
    let now = Date.UTC(2026, 11, 6, 23, 55)
    const clock: Clock = {
      now: () => now,
      async sleep(ms) {
        sleeping()
        await halted
        now += ms
      },
    }
    const store = createMemoryRawStore(rawRegistry)
    const put = store.put.bind(store)
    Object.assign(store, {
      put: async (...args: Parameters<typeof put>) => {
        if (args[0] !== 'poe2scout' || args[1] === 'leagues') {
          return put(...args)
        }
        await asleep
        setTimeout(halt, 0)
        throw ioError()
      },
    })
    const fake = fakeFetch(() => now, {
      answers: {
        [`poe-ninja|unique-overview|${RoA}|UniqueArmours`]: uniques([7]),
      },
    })
    const summary = await runBackfill({
      fetch: fake.fetch,
      store,
      clock,
      leagues: { ninja: [RoA], scout: [RoA] },
      log: { info: () => undefined },
      env: {},
    })
    expect(requested(fake.calls, 'unique-history')).toHaveLength(0)
    expect(summary.stops).toHaveLength(2)
    expect(summary.failures).toEqual([
      expect.objectContaining({ source: 'poe2scout' }),
    ])
  })
})
