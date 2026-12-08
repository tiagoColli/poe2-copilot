import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isForbiddenUrl } from '@poe2/core'
import { snapshotFileProblems } from '@poe2/core/http-snapshots'
import { replayClient } from '@poe2/sources/testing'
import { SnapshotAgent } from 'undici'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { adapters } from './adapters.ts'
import { defineSource } from './define.ts'
import { SourceResponseError } from './errors.ts'
import { fetchSource } from './fetch.ts'
import type { SourceAdapter } from './define.ts'
import {
  entryParams,
  currentScoutLeague,
  firstHashes,
  pinRecordLeague,
  scrubTrade2Fetch,
  trade2RecordLeague,
  fixturePath,
  fixturesDir,
  recordList,
  trimExchangeHour,
  trimOverview,
  trimScoutCategories,
  trimScoutCategoryPage,
  trimScoutItems,
  trimScoutLeagues,
  type RecordEntry,
} from './fixtures.ts'
import { exchangeHourResponse } from './ggg.ts'
import { trade2 } from './trade2.ts'
import { repoeRecordEntries } from './repoe-fixtures.ts'
import { rawMarket } from './test-ggg-hour.ts'
import { trade2DataRecordEntries } from './trade2-data-fixtures.ts'
import { treeRecordEntries } from './tree-fixtures.ts'

const chainedEntries = [...recordList, ...treeRecordEntries()]

const everyEntry = [
  ...chainedEntries,
  ...repoeRecordEntries(),
  ...trade2DataRecordEntries(),
]

const onDisk = globSync('**/*.json', { cwd: fixturesDir })
  .map(file => file.replaceAll('\\', '/'))
  .sort()

type Replayed = {
  params: { ok: true; params: unknown } | { ok: false; reason: string }
  replay?: { cache: string; data: unknown; body: Buffer } | { error: unknown }
}

type StoredFile = {
  snapshot?: { timestamp?: unknown; responses?: { statusCode?: unknown }[] }
}[]

function storedFile(file: string): StoredFile {
  return JSON.parse(readFileSync(fixturePath(file), 'utf8')) as StoredFile
}

/** When the file's one entry was recorded: the `now` a clock-built entry was requested with. */
function recordedAt(file: string): Date {
  const timestamp = storedFile(file)[0]?.snapshot?.timestamp
  const at = typeof timestamp === 'string' ? new Date(timestamp) : undefined
  if (at === undefined || Number.isNaN(at.getTime())) {
    throw new Error(`${file} has no recorded timestamp`)
  }
  return at
}

function storedStatuses(file: string): unknown[] {
  return storedFile(file).flatMap(({ snapshot }) =>
    (snapshot?.responses ?? []).map(response => response.statusCode),
  )
}

/**
 * Replays the record list in order, resolving each entry's params as the
 * record script does: from the data earlier entries of the same adapter
 * replayed.
 */
async function replayRecordList(): Promise<Map<RecordEntry, Replayed>> {
  const data = new Map<SourceAdapter, Map<string, unknown>>()
  const replayed = new Map<RecordEntry, Replayed>()
  for (const entry of chainedEntries) {
    const { adapter, endpoint, file } = entry
    const earlier = data.get(adapter) ?? new Map<string, unknown>()
    data.set(adapter, earlier)
    let params: Replayed['params']
    try {
      const now = entry.paramsAt === undefined ? new Date() : recordedAt(file)
      params = entryParams(entry, earlier, now)
    } catch (error) {
      params = { ok: false, reason: String(error) }
    }
    if (!params.ok) {
      replayed.set(entry, { params })
      continue
    }
    try {
      const { http, close } = await replayClient(file, { adapters: [adapter] })
      try {
        const result = await fetchSource(http, adapter, endpoint, params.params)
        if (entry.status === undefined) earlier.set(endpoint, result.data)
        replayed.set(entry, { params, replay: result })
      } finally {
        await close()
      }
    } catch (error) {
      replayed.set(entry, { params, replay: { error } })
    }
  }
  return replayed
}

let replayed: Map<RecordEntry, Replayed>

beforeAll(async () => {
  replayed = await replayRecordList()
})

function replayOf(entry: RecordEntry) {
  const found = replayed.get(entry)
  if (found === undefined) throw new Error(`${entry.file} was not replayed`)
  if (!found.params.ok) throw new Error(`${entry.file}: ${found.params.reason}`)
  return { params: found.params.params, replay: found.replay }
}

describe('committed fixtures', () => {
  test('there is at least one fixture', () => {
    expect(onDisk.length).toBeGreaterThanOrEqual(1)
  })

  test.each(onDisk)(
    'every committed fixture holds one 200 response and only allow-listed headers (%s)',
    file => {
      const parsed: unknown = JSON.parse(
        readFileSync(fixturePath(file), 'utf8'),
      )
      expect(snapshotFileProblems(parsed)).toEqual([])
    },
  )

  test('the fixtures on disk are exactly the record lists', () => {
    expect(onDisk).toEqual(everyEntry.map(entry => entry.file).sort())
  })

  test.each(recordList)(
    'each committed file holds the status its record entry declares ($file)',
    entry => {
      expect(storedStatuses(entry.file)).toEqual([entry.status ?? 200])
    },
  )

  test.each(chainedEntries)(
    'every record-list entry replays and matches its schema ($file)',
    entry => {
      const { adapter, endpoint } = entry
      const { replay } = replayOf(entry)
      if (entry.status !== undefined) {
        const error =
          replay !== undefined && 'error' in replay ? replay.error : undefined
        expect(error).toBeInstanceOf(SourceResponseError)
        expect(error).toMatchObject({ status: entry.status })
        return
      }
      if (replay === undefined || 'error' in replay) throw replay?.error
      const ttl = adapter.endpoints[endpoint]?.cacheTtlMs ?? adapter.cacheTtlMs
      expect(replay.cache).toBe(ttl === 0 ? 'bypass' : 'miss')
      const body: unknown = JSON.parse(replay.body.toString('utf8'))
      expect(adapter.endpoints[endpoint]?.response.parse(body)).toEqual(
        replay.data,
      )
    },
  )

  test.each(everyEntry)('no recorded URL is a forum URL ($file)', entry => {
    const definition = entry.adapter.endpoints[entry.endpoint]
    if (definition === undefined) {
      throw new Error(`no endpoint ${entry.endpoint}`)
    }
    const params = replayed.has(entry) ? replayOf(entry).params : entry.params
    const url = definition.url(definition.params.parse(params))
    expect(isForbiddenUrl(url)).toBe(false)
  })

  test('every adapter endpoint has a record entry, so the forum check covers it', () => {
    const declared = adapters.flatMap(adapter =>
      Object.keys(adapter.endpoints).map(
        endpoint => `${adapter.name}/${endpoint}`,
      ),
    )
    const recorded = new Set(
      everyEntry.map(({ adapter, endpoint }) => `${adapter.name}/${endpoint}`),
    )
    expect(declared.filter(key => !recorded.has(key))).toEqual([])
  })

  test('the playback agent is closed when the client cannot be built', async () => {
    const [entry] = recordList
    if (entry === undefined) throw new Error('the record list is empty')
    const unlimited = defineSource({
      ...entry.adapter,
      rateLimit: { rules: [] },
    })
    const close = vi.spyOn(SnapshotAgent.prototype, 'close')
    try {
      await expect(
        replayClient(entry.file, { adapters: [unlimited] }),
      ).rejects.toThrow('rateLimit needs at least one rule')
      expect(close).toHaveBeenCalledTimes(1)
    } finally {
      close.mockRestore()
    }
  })

  test('a fixture path uses the platform separator', () => {
    expect(fixturePath('a/b.json', 'root')).toBe(join('root', 'a', 'b.json'))
  })
})

const trim = (page: unknown): unknown =>
  JSON.parse(trimOverview(Buffer.from(JSON.stringify(page))).toString('utf8'))

const line = (id: string) => ({ id, primaryValue: 1 })
const item = (id: string) => ({ id, name: id.toUpperCase() })
const core = { primary: 'divine', rates: { exalted: 372 }, items: [item('d')] }

describe('trimOverview', () => {
  test('trimOverview keeps the first 3 lines and only their items', () => {
    const page = {
      core,
      lines: ['a', 'b', 'c', 'd', 'e'].map(line),
      items: ['a', 'b', 'c', 'd', 'e', 'z'].map(item),
    }
    expect(trim(page)).toEqual({
      core,
      lines: ['a', 'b', 'c'].map(line),
      items: ['a', 'b', 'c'].map(item),
    })
  })

  test('kept items keep their own source order', () => {
    const page = {
      lines: ['a', 'b', 'c', 'd'].map(line),
      items: ['d', 'c', 'a', 'b'].map(item),
    }
    expect(trim(page)).toEqual({
      lines: ['a', 'b', 'c'].map(line),
      items: ['c', 'a', 'b'].map(item),
    })
  })

  test('fewer than 3 lines are all kept, with their items', () => {
    const page = { lines: ['a', 'b'].map(line), items: ['b', 'a'].map(item) }
    expect(trim(page)).toEqual(page)
  })

  test('an empty overview comes back unchanged', () => {
    const page = { core, lines: [], items: [] }
    expect(trim(page)).toEqual(page)
  })

  test('a unique overview keeps 3 lines and gets no items key', () => {
    const page = { core, lines: ['a', 'b', 'c', 'd', 'e'].map(line) }
    const trimmed = trim(page)
    expect(trimmed).toEqual({ core, lines: ['a', 'b', 'c'].map(line) })
    expect(Object.keys(trimmed as object)).toEqual(['core', 'lines'])
  })

  test('a body with only empty lines gets no key added', () => {
    expect(trim({ lines: [] })).toEqual({ lines: [] })
    expect(Object.keys(trim({ lines: [] }) as object)).toEqual(['lines'])
  })

  test('another top-level key is kept', () => {
    expect(trim({ foo: 1, lines: [line('a')] })).toEqual({
      foo: 1,
      lines: [line('a')],
    })
  })

  test.each([
    ['not JSON', 'oops'],
    ['lines not an array', '{"lines":{}}'],
    ['no lines', '{"core":{}}'],
    ['a JSON array', '[{"lines":[]}]'],
    ['null', 'null'],
  ])('a body that is %s throws not an overview', (_name, text) => {
    expect(() => trimOverview(Buffer.from(text))).toThrow('not an overview')
  })

  test('a kept line with no item is kept and no item is invented', () => {
    const page = { lines: ['a', 'b'].map(line), items: [item('a')] }
    expect(trim(page)).toEqual(page)
  })
})

describe('poe2scout trims', () => {
  const buffer = (value: unknown) => Buffer.from(JSON.stringify(value))
  const run = (trim: (body: Buffer) => Buffer, value: unknown): unknown =>
    JSON.parse(trim(buffer(value)).toString('utf8'))
  const league = (at: number, current: boolean) => ({
    Value: `League ${String(at)}`,
    IsCurrent: current,
    Extra: at,
  })
  const category = (at: number, apiId = `c${String(at)}`) => ({
    ApiId: apiId,
    Label: apiId,
  })
  const item = (at: number, apiId = `i${String(at)}`) => ({
    ItemId: at,
    ApiId: apiId,
  })
  const items = (count: number, divineAt?: number) =>
    Array.from({ length: count }, (_row, at) =>
      item(at, at === divineAt ? 'divine' : undefined),
    )
  const ids = (list: unknown) =>
    (list as { ItemId: number }[]).map(each => each.ItemId)

  test('trimScoutLeagues keeps every current league and the first ended one, in order', () => {
    const leagues = Array.from({ length: 12 }, (_row, at) =>
      league(at, [0, 1, 4, 5].includes(at)),
    )
    const kept = run(trimScoutLeagues, leagues) as typeof leagues
    expect(kept).toEqual([0, 1, 2, 4, 5].map(at => leagues[at]))
  })

  test('trimScoutLeagues keeps three current leagues', () => {
    const leagues = [0, 1, 2].map(at => league(at, true))
    expect(run(trimScoutLeagues, leagues)).toEqual(leagues)
  })

  test.each([{}, 'not json'])('trimScoutLeagues throws on %j', body => {
    expect(() =>
      trimScoutLeagues(
        Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
      ),
    ).toThrow('not a poe2scout league list')
  })

  test('trimScoutCategories keeps the first 3 currency and 2 unique categories', () => {
    const body = {
      CurrencyCategories: Array.from({ length: 17 }, (_row, at) =>
        category(at, at === 0 ? 'currency' : undefined),
      ),
      UniqueCategories: Array.from({ length: 7 }, (_row, at) => category(at)),
    }
    expect(run(trimScoutCategories, body)).toEqual({
      CurrencyCategories: body.CurrencyCategories.slice(0, 3),
      UniqueCategories: body.UniqueCategories.slice(0, 2),
    })
  })

  test('trimScoutCategories adds the currency category when it is not among the first', () => {
    const body = {
      CurrencyCategories: Array.from({ length: 17 }, (_row, at) =>
        category(at, at === 10 ? 'currency' : undefined),
      ),
      UniqueCategories: [],
    }
    const kept = run(trimScoutCategories, body) as typeof body
    expect(kept.CurrencyCategories).toEqual(
      [0, 1, 2, 10].map(at => body.CurrencyCategories[at]),
    )
  })

  test('trimScoutCategories throws without a CurrencyCategories array', () => {
    expect(() => trimScoutCategories(buffer({ UniqueCategories: [] }))).toThrow(
      'not a poe2scout category list',
    )
  })

  test('trimScoutItems keeps the first 3 items and the Divine Orb', () => {
    expect(ids(run(trimScoutItems, items(10, 7)))).toEqual([0, 1, 2, 7])
  })

  test('trimScoutItems keeps three items when the Divine Orb is among them', () => {
    expect(ids(run(trimScoutItems, items(10, 1)))).toEqual([0, 1, 2])
  })

  test('trimScoutItems keeps three items when there is no Divine Orb', () => {
    expect(ids(run(trimScoutItems, items(10)))).toEqual([0, 1, 2])
  })

  test('trimScoutItems keeps a list shorter than the trim', () => {
    expect(ids(run(trimScoutItems, items(2)))).toEqual([0, 1])
  })

  test('trimScoutItems throws on a body that is not a list', () => {
    expect(() => trimScoutItems(buffer({}))).toThrow(
      'not a poe2scout item list',
    )
  })

  test('trimScoutCategoryPage trims Items and leaves the page counters', () => {
    const page = { CurrentPage: 1, Pages: 1, Total: 10, Items: items(10, 5) }
    const kept = run(trimScoutCategoryPage, page) as typeof page
    expect(ids(kept.Items)).toEqual([0, 1, 2, 5])
    expect([kept.CurrentPage, kept.Pages, kept.Total]).toEqual([1, 1, 10])
  })

  test.each([{ CurrentPage: 1 }, 'not json'])(
    'trimScoutCategoryPage throws on %j',
    body => {
      expect(() =>
        trimScoutCategoryPage(
          Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
        ),
      ).toThrow('not a poe2scout category page')
    },
  )

  test('currentScoutLeague picks the first current league', () => {
    const leagues = [
      { name: 'Ended', isCurrent: false },
      { name: 'A', isCurrent: true },
      { name: 'B', isCurrent: true },
    ]
    expect(currentScoutLeague(leagues)).toBe('A')
  })

  test.each([[[]], [[{ name: 'Ended', isCurrent: false }]]])(
    'currentScoutLeague throws without a current league in %j',
    leagues => {
      expect(() => currentScoutLeague(leagues)).toThrow(
        'no current league in the poe2scout list',
      )
    },
  )
})

describe('trimExchangeHour', () => {
  const market = (league: string, n: number) =>
    rawMarket(league, [
      `Metadata/Items/A${String(n)}`,
      `Metadata/Items/B${String(n)}`,
    ])
  const hour = (...markets: unknown[]) => ({
    next_change_id: 1796403600,
    markets,
  })
  const trimmed = (body: unknown) =>
    JSON.parse(
      trimExchangeHour(Buffer.from(JSON.stringify(body))).toString('utf8'),
    ) as {
      next_change_id: number
      markets: { league: string; market_id: string }[]
    }
  const kept = (body: unknown) =>
    trimmed(body).markets.map(
      each =>
        `${each.league}:${each.market_id.split('|')[0]?.replace('Metadata/Items/A', '') ?? ''}`,
    )

  test('the ggg hour record entry is trimmed with trimExchangeHour', () => {
    const entry = recordList.find(
      each => each.file === 'ggg/currency-exchange-hour.json',
    )
    expect(entry?.trim).toBe(trimExchangeHour)
  })

  test('trimExchangeHour keeps 3 markets of each of the first 2 public leagues', () => {
    const body = hour(
      ...[1, 2, 3, 4, 5].map(n => market('A', n)),
      ...[6, 7, 8, 9].map(n => market('B', n)),
      ...[10, 11].map(n => market('C', n)),
    )
    expect(kept(body)).toEqual(['A:1', 'A:2', 'A:3', 'B:6', 'B:7', 'B:8'])
    expect(trimmed(body).next_change_id).toBe(1796403600)
  })

  test('leagues count by first appearance and markets keep their source order', () => {
    const body = hour(
      market('A', 1),
      market('B', 2),
      market('A', 3),
      market('C', 4),
      market('B', 5),
    )
    expect(kept(body)).toEqual(['A:1', 'B:2', 'A:3', 'B:5'])
  })

  test('a private (PL…) league is never kept', () => {
    const body = hour(
      market('Full Release Stallathon (PL88398)', 1),
      market('A', 2),
      market('B', 3),
    )
    expect(kept(body)).toEqual(['A:2', 'B:3'])
  })

  test('an hour of private leagues only keeps no market', () => {
    expect(kept(hour(market('X (PL1)', 1), market('Y (PL12345)', 2)))).toEqual(
      [],
    )
  })

  test.each(['Somewhere (PLAN)', '(PL88398) Somewhere'])(
    'a league named %s is public: only a trailing (PL<digits>) is private',
    league => {
      expect(kept(hour(market(league, 1)))).toEqual([`${league}:1`])
    },
  )

  test('one public league with 2 markets keeps both', () => {
    expect(kept(hour(market('A', 1), market('A', 2)))).toEqual(['A:1', 'A:2'])
  })

  test.each([
    ['an empty object', '{}'],
    ['an array', '[]'],
    ['not JSON', 'nope'],
    ['markets that are not an array', '{"markets":{}}'],
  ])('%s is not a currency exchange hour', (_name, text) => {
    expect(() => trimExchangeHour(Buffer.from(text))).toThrow(
      'not a currency exchange hour',
    )
  })

  test('the trimmed hour still matches the endpoint schema', () => {
    const body = hour(...[1, 2, 3, 4].map(n => market('A', n)), market('B', 5))
    const parsed = exchangeHourResponse.parse(trimmed(body))
    expect(parsed.markets).toHaveLength(4)
  })
})

describe('trade2 record helpers', () => {
  const league = (id: string, realm = 'poe2') => ({ id, realm, text: id })
  const today = [
    'Forbidden Rites',
    'HC Forbidden Rites',
    'Runes of Aldur',
    'HC Runes of Aldur',
    'Standard',
    'Hardcore',
  ].map(id => league(id))
  const body = (list: readonly { id: string }[]) =>
    Buffer.from(JSON.stringify({ result: list }))
  const idsOf = (buffer: Buffer) =>
    (
      JSON.parse(buffer.toString('utf8')) as { result: { id: string }[] }
    ).result.map(l => l.id)
  const entry = (endpoint: string) => {
    const found = recordList.find(
      e => e.adapter === trade2 && e.endpoint === endpoint,
    )
    if (found === undefined) throw new Error(`no trade2 ${endpoint} entry`)
    return found
  }

  test('RL1: the first temporary league wins', () => {
    expect(trade2RecordLeague(today)).toBe('Forbidden Rites')
  })

  test('RL2: permanent, HC and SSF leagues are skipped', () => {
    expect(
      trade2RecordLeague(
        ['Standard', 'Hardcore', 'SSF Standard', 'HC SSF Standard', 'Dawn'].map(
          id => league(id),
        ),
      ),
    ).toBe('Dawn')
  })

  test('RL3: only permanent leagues throws', () => {
    expect(() =>
      trade2RecordLeague([league('Standard'), league('Hardcore')]),
    ).toThrow('no trade2 league to record on')
  })

  test('RL4: another realm is skipped', () => {
    expect(trade2RecordLeague([league('Other', 'pc'), league('Dawn')])).toBe(
      'Dawn',
    )
  })

  test('RL5: the pin moves a league first, the rest keep their order', () => {
    const pinned = pinRecordLeague(body(today), 'Runes of Aldur')
    expect(idsOf(pinned)).toEqual([
      'Runes of Aldur',
      'Forbidden Rites',
      'HC Forbidden Rites',
      'HC Runes of Aldur',
      'Standard',
      'Hardcore',
    ])
    const leagues = (JSON.parse(pinned.toString('utf8')) as { result: never[] })
      .result
    expect(trade2RecordLeague(leagues)).toBe('Runes of Aldur')
  })

  test('RL6: a league not in the list throws', () => {
    expect(() => pinRecordLeague(body(today), 'Nope')).toThrow()
  })

  test.each([undefined, ''])(
    'RL7: pin %j leaves the body as it is',
    override => {
      const input = body(today)
      expect(pinRecordLeague(input, override).equals(input)).toBe(true)
    },
  )

  test('RL8: firstHashes', () => {
    expect(() => firstHashes([], 3)).toThrow('the search returned no results')
    expect(firstHashes(['a', 'b'], 3)).toEqual(['a', 'b'])
    expect(firstHashes(['a', 'b', 'c', 'd', 'e'], 3)).toEqual(['a', 'b', 'c'])
  })

  test('RL9: search chains after leagues, fetch after search, leagues has the pin trim', () => {
    expect(entry('search').after?.endpoint).toBe('leagues')
    expect(entry('fetch').after?.endpoint).toBe('search')
    expect(entry('leagues').trim).toBeTypeOf('function')
    expect(entry('fetch').scrub).toBe(scrubTrade2Fetch)
  })

  test.each(['Standard', 'HC Runes of Aldur', 'SSF Standard'])(
    'RL10: pinning %s throws, the rule would skip it',
    override => {
      const list = [...today, league('SSF Standard')]
      expect(() => pinRecordLeague(body(list), override)).toThrow()
    },
  )

  test('RL11: a pinned body still parses with the leagues schema', () => {
    const pinned = pinRecordLeague(body(today), 'Runes of Aldur')
    expect(
      trade2.endpoints.leagues.response.safeParse(
        JSON.parse(pinned.toString('utf8')),
      ).success,
    ).toBe(true)
  })

  test('RL12: the search params read no environment', () => {
    vi.stubEnv('TRADE2_RECORD_LEAGUE', 'Runes of Aldur')
    try {
      const params = entryParams(
        entry('search'),
        new Map([['leagues', { result: today }]]),
        new Date(),
      )
      expect(params).toMatchObject({
        ok: true,
        params: { league: 'Forbidden Rites' },
      })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  describe('scrubTrade2Fetch', () => {
    const result = (name: string) => ({
      id: 'h',
      listing: {
        method: 'psapi',
        indexed: '2026-12-08T00:01:50Z',
        whisper: '@x hi',
        whisper_token: 'tok',
        stash: { name: 'note', x: 0, y: 0 },
        account: { name, online: null, lastCharacterName: 'Char' },
      },
      item: { name: 'Ring' },
    })
    const scrub = (results: unknown[]) =>
      scrubTrade2Fetch(Buffer.from(JSON.stringify({ result: results })))

    test('SC1: the four fields go, the rest stays', () => {
      const out = JSON.parse(scrub([result('A#1')]).toString('utf8')) as {
        result: {
          listing: Record<string, unknown> & { account: object }
          item: object
        }[]
      }
      const [first] = out.result
      expect(first?.listing).not.toHaveProperty('whisper')
      expect(first?.listing).not.toHaveProperty('whisper_token')
      expect(first?.listing).not.toHaveProperty('stash')
      expect(first?.listing.account).not.toHaveProperty('lastCharacterName')
      expect(first?.listing.account).toEqual({
        name: 'Seller1#0001',
        online: null,
      })
      expect(first?.item).toEqual({ name: 'Ring' })
    })

    test('SC2: null results stay null', () => {
      const out = JSON.parse(scrub([null, result('A#1')]).toString('utf8')) as {
        result: unknown[]
      }
      expect(out.result[0]).toBeNull()
    })

    test('SC3: the scrubbed body still parses with the fetch schema', () => {
      const out = JSON.parse(scrub([null, result('A#1')]).toString('utf8'))
      expect(trade2.endpoints.fetch.response.safeParse(out).success).toBe(true)
    })

    test('SC4: sellers are pseudonymised by first appearance, no real name is left', () => {
      const text = scrub([
        result('A#1'),
        result('B#2'),
        result('A#1'),
      ]).toString('utf8')
      const names = (
        JSON.parse(text) as {
          result: { listing: { account: { name: string } } }[]
        }
      ).result.map(r => r.listing.account.name)
      expect(names).toEqual(['Seller1#0001', 'Seller2#0002', 'Seller1#0001'])
      expect(text).not.toContain('A#1')
      expect(text).not.toContain('B#2')
    })
  })
})
