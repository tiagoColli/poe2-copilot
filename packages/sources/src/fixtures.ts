import { join } from 'node:path'
import type { z } from 'zod'
import type { SourceAdapter, SourceEndpoints } from './define.ts'
import { currentHour, ggg, lastCompleteHour } from './ggg.ts'
import { gggtracker } from './gggtracker.ts'
import { poe2scout } from './poe2scout.ts'
import { poeNinja } from './poe-ninja.ts'
import { trade2 } from './trade2.ts'

export type RecordAfter = {
  endpoint: string
  params: (data: unknown) => unknown
}

export type RecordEntry = {
  adapter: SourceAdapter
  endpoint: string
  params: unknown
  /** Builds `params` from the data an earlier entry of the same adapter recorded. */
  after?: RecordAfter
  /** Builds `params` from the time the entry is recorded; a replay passes the file's recorded time. */
  paramsAt?: (now: Date) => unknown
  /** Relative to the fixtures folder, always written with `/`. */
  file: string
  /** Rewrites each saved response body before the file is kept. */
  scrub?: (body: Buffer) => Buffer
  /**
   * Cuts the recorded body down before it is saved. The result must still
   * match the endpoint's schema; a throw saves nothing.
   */
  trim?: (body: Buffer) => Buffer
  /** The entry is expected to answer 404: that response is the fixture, and no data is kept from it. */
  status?: 404
}

export function recordEntry<
  N extends string,
  E extends SourceEndpoints,
  K extends keyof E & string,
>(
  adapter: SourceAdapter<N, E>,
  endpoint: K,
  params: z.input<E[K]['params']>,
  file: string,
  { scrub, trim }: Pick<RecordEntry, 'scrub' | 'trim'> = {},
): RecordEntry {
  return {
    adapter,
    endpoint,
    params,
    file,
    ...(scrub ? { scrub } : {}),
    ...(trim ? { trim } : {}),
  }
}

export function recordEntryAfter<
  N extends string,
  E extends SourceEndpoints,
  K extends keyof E & string,
  A extends keyof E & string,
>(
  adapter: SourceAdapter<N, E>,
  endpoint: K,
  after: A,
  params: (data: z.output<E[A]['response']>) => z.input<E[K]['params']>,
  file: string,
  { scrub, trim }: Pick<RecordEntry, 'scrub' | 'trim'> = {},
): RecordEntry {
  return {
    adapter,
    endpoint,
    params: undefined,
    after: { endpoint: after, params: params as (data: unknown) => unknown },
    file,
    ...(scrub ? { scrub } : {}),
    ...(trim ? { trim } : {}),
  }
}

export function recordEntryAt<
  N extends string,
  E extends SourceEndpoints,
  K extends keyof E & string,
>(
  adapter: SourceAdapter<N, E>,
  endpoint: K,
  paramsAt: (now: Date) => z.input<E[K]['params']>,
  file: string,
  { scrub, trim, status }: Pick<RecordEntry, 'scrub' | 'trim' | 'status'> = {},
): RecordEntry {
  return {
    adapter,
    endpoint,
    params: undefined,
    paramsAt,
    file,
    ...(scrub ? { scrub } : {}),
    ...(trim ? { trim } : {}),
    ...(status === undefined ? {} : { status }),
  }
}

export type EntryParams =
  { ok: true; params: unknown } | { ok: false; reason: string }

/**
 * The params to request an entry with. `recorded` holds, by endpoint, the
 * data that earlier entries of the same adapter recorded; `now` is the time
 * the entry is recorded, or was recorded when it is replayed.
 */
export function entryParams(
  entry: RecordEntry,
  recorded: ReadonlyMap<string, unknown>,
  now: Date,
): EntryParams {
  const { after, paramsAt } = entry
  if (paramsAt !== undefined) return { ok: true, params: paramsAt(now) }
  if (after === undefined) return { ok: true, params: entry.params }
  if (!recorded.has(after.endpoint)) {
    return { ok: false, reason: `needs ${after.endpoint}` }
  }
  return { ok: true, params: after.params(recorded.get(after.endpoint)) }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

type ActivityPage = { activity?: { type?: unknown; data?: unknown }[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Replaces each forum post's `body_html` with a short stand-in and keeps only
 * the `id` of every other item, so no GGG or Reddit text is kept.
 */
export function scrubActivityBodies(body: Buffer): Buffer {
  const page = JSON.parse(body.toString('utf8')) as ActivityPage
  for (const item of page.activity ?? []) {
    const data = item.data
    if (item.type === 'forum_post' && isRecord(data)) {
      data.body_html = activityStandIn(
        String(data.thread_title),
        String(data.id),
      )
    } else {
      item.data = isRecord(data) && 'id' in data ? { id: data.id } : {}
    }
  }
  return Buffer.from(JSON.stringify(page))
}

export const TRIM_LINES = 3

export const TRIM_LEAGUES = 2
export const TRIM_MARKETS = 3

const PRIVATE_LEAGUE = /\(PL\d+\)$/

function exchangeHourOf(
  body: Buffer,
): Record<string, unknown> & { markets: unknown[] } {
  let hour: unknown
  try {
    hour = JSON.parse(body.toString('utf8'))
  } catch {
    throw new Error('not a currency exchange hour: the body is not JSON')
  }
  if (!isRecord(hour) || !Array.isArray(hour.markets)) {
    throw new Error('not a currency exchange hour: no markets array')
  }
  return hour as Record<string, unknown> & { markets: unknown[] }
}

/**
 * Keeps, in source order, the first `TRIM_MARKETS` markets of each of the
 * first `TRIM_LEAGUES` public leagues. A private league ends in `(PL<id>)`
 * and is never kept. Other keys are kept.
 */
export function trimExchangeHour(body: Buffer): Buffer {
  const hour = exchangeHourOf(body)
  const leagueOf = (market: unknown) =>
    isRecord(market) && typeof market.league === 'string'
      ? market.league
      : undefined
  const publicLeagues = [
    ...new Set(
      hour.markets
        .map(leagueOf)
        .filter(league => league !== undefined && !PRIVATE_LEAGUE.test(league)),
    ),
  ].slice(0, TRIM_LEAGUES)
  const kept = new Map(publicLeagues.map(league => [league, 0]))
  const markets = hour.markets.filter(market => {
    const league = leagueOf(market)
    const count = league === undefined ? undefined : kept.get(league)
    if (league === undefined || count === undefined || count >= TRIM_MARKETS) {
      return false
    }
    kept.set(league, count + 1)
    return true
  })
  return Buffer.from(JSON.stringify({ ...hour, markets }))
}

function overviewOf(
  body: Buffer,
): Record<string, unknown> & { lines: unknown[] } {
  let page: unknown
  try {
    page = JSON.parse(body.toString('utf8'))
  } catch {
    throw new Error('not an overview: the body is not JSON')
  }
  if (!isRecord(page) || !Array.isArray(page.lines)) {
    throw new Error('not an overview: no lines array')
  }
  return page as Record<string, unknown> & { lines: unknown[] }
}

/**
 * Keeps the first `TRIM_LINES` lines of a poe.ninja overview and, when it has
 * an `items` list, only the items those lines reference. Other keys are kept.
 */
export function trimOverview(body: Buffer): Buffer {
  const page = overviewOf(body)
  const lines = page.lines.slice(0, TRIM_LINES)
  const kept = new Set(
    lines.map(line => (isRecord(line) ? line.id : undefined)),
  )
  const trimmed: Record<string, unknown> = { ...page, lines }
  if (Array.isArray(page.items)) {
    trimmed.items = page.items.filter(
      item => isRecord(item) && kept.has(item.id),
    )
  }
  return Buffer.from(JSON.stringify(trimmed))
}

export const TRIM_ITEMS = 3
export const DIVINE_ITEM_ID = 291

const TRIM_CURRENCY_CATEGORIES = 3
const TRIM_UNIQUE_CATEGORIES = 2

function scoutBody(body: Buffer, kind: string): unknown {
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    throw new Error(`not a poe2scout ${kind}: the body is not JSON`)
  }
}

function scoutPage(
  body: Buffer,
  kind: string,
  key: string,
): { page: Record<string, unknown>; list: unknown[] } {
  const page = scoutBody(body, kind)
  const list = isRecord(page) ? page[key] : undefined
  if (!isRecord(page) || !Array.isArray(list)) {
    throw new Error(`not a poe2scout ${kind}: no ${key} array`)
  }
  return { page, list }
}

function hasApiId(entry: unknown, apiId: string): boolean {
  return isRecord(entry) && entry.ApiId === apiId
}

/** The first `count` entries plus the one with `apiId`, in source order. */
function firstAnd(list: unknown[], count: number, apiId: string): unknown[] {
  const wanted = list.findIndex(entry => hasApiId(entry, apiId))
  return list.filter((_entry, at) => at < count || at === wanted)
}

const firstAndDivine = (list: unknown[]) => firstAnd(list, TRIM_ITEMS, 'divine')

/**
 * Keeps every current poe2scout league and the first ended one, so a replay
 * of `currentScoutLeague` picks the league that was recorded.
 */
export function trimScoutLeagues(body: Buffer): Buffer {
  const leagues = scoutBody(body, 'league list')
  if (!Array.isArray(leagues)) {
    throw new Error('not a poe2scout league list: the body is not an array')
  }
  const ended = leagues.findIndex(
    league => !(isRecord(league) && league.IsCurrent === true),
  )
  const kept = leagues.filter(
    (league, at) =>
      at === ended || (isRecord(league) && league.IsCurrent === true),
  )
  return Buffer.from(JSON.stringify(kept))
}

/**
 * Keeps the first 3 currency categories (plus `currency`) and the first 2
 * unique ones.
 */
export function trimScoutCategories(body: Buffer): Buffer {
  const { page, list } = scoutPage(body, 'category list', 'CurrencyCategories')
  const unique = page.UniqueCategories
  const trimmed = {
    ...page,
    CurrencyCategories: firstAnd(list, TRIM_CURRENCY_CATEGORIES, 'currency'),
    ...(Array.isArray(unique)
      ? { UniqueCategories: unique.slice(0, TRIM_UNIQUE_CATEGORIES) }
      : {}),
  }
  return Buffer.from(JSON.stringify(trimmed))
}

/** Keeps the first 3 items of a poe2scout item list and the Divine Orb. */
export function trimScoutItems(body: Buffer): Buffer {
  const items = scoutBody(body, 'item list')
  if (!Array.isArray(items)) {
    throw new Error('not a poe2scout item list: the body is not an array')
  }
  return Buffer.from(JSON.stringify(firstAndDivine(items)))
}

/** `trimScoutItems` for a `Currencies/ByCategory` page; counters stay. */
export function trimScoutCategoryPage(body: Buffer): Buffer {
  const { page, list } = scoutPage(body, 'category page', 'Items')
  return Buffer.from(JSON.stringify({ ...page, Items: firstAndDivine(list) }))
}

export function currentScoutLeague(
  leagues: readonly { name: string; isCurrent: boolean }[],
): string {
  const current = leagues.find(league => league.isCurrent)
  if (current === undefined) {
    throw new Error('no current league in the poe2scout list')
  }
  return current.name
}

export function activityStandIn(threadTitle: string, id: string): string {
  return `<h3>${escapeHtml(threadTitle)}</h3><br/>Synthetic body for post ${id}.`
}

export const fixturesDir = join(import.meta.dirname, '..', 'fixtures')

export function fixturePath(file: string, dir: string = fixturesDir): string {
  return join(dir, ...file.split('/'))
}

const SEGMENT = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9_-])?$/
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

/** Why a record entry's file is refused, or undefined when it may be used. */
export function recordFileProblem(file: string): string | undefined {
  const usable =
    file.endsWith('.json') &&
    file
      .split('/')
      .every(part => SEGMENT.test(part) && !WINDOWS_DEVICE.test(part))
  return usable
    ? undefined
    : `record entry file must be a relative .json path with / separators: ${file}`
}

export const NOT_A_LEAGUE = 'Not A League'

export function currentLeague(leagues: readonly { name: string }[]): string {
  const [first] = leagues
  if (first === undefined) throw new Error('the leagues list is empty')
  return first.name
}

const scoutLeague = (leagues: Parameters<typeof currentScoutLeague>[0]) => ({
  league: currentScoutLeague(leagues),
})

type TradeLeague = { id: string; realm: string }

function isTemporaryLeague(league: TradeLeague): boolean {
  return (
    league.realm === 'poe2' &&
    league.id !== 'Standard' &&
    league.id !== 'Hardcore' &&
    !league.id.startsWith('HC ') &&
    !league.id.startsWith('SSF')
  )
}

/** The first poe2 league that is not a permanent, hardcore or SSF one. */
export function trade2RecordLeague(leagues: readonly TradeLeague[]): string {
  const league = leagues.find(isTemporaryLeague)
  if (league === undefined) throw new Error('no trade2 league to record on')
  return league.id
}

/**
 * Moves the league named by `override` to the front of a recorded trade2
 * league list, so the record rule and a replay both pick it. Runs at record
 * time only. Nothing or `''` leaves the body as it is.
 */
export function pinRecordLeague(
  body: Buffer,
  override: string | undefined,
): Buffer {
  if (override === undefined || override === '') return body
  const parsed = JSON.parse(body.toString('utf8')) as {
    result: TradeLeague[]
  }
  const chosen = parsed.result.find(league => league.id === override)
  if (chosen === undefined || !isTemporaryLeague(chosen)) {
    throw new Error(
      `${override} is not a temporary poe2 league in the trade2 league list`,
    )
  }
  const result = [chosen, ...parsed.result.filter(league => league !== chosen)]
  return Buffer.from(JSON.stringify({ ...parsed, result }))
}

export function firstHashes(
  hashes: readonly string[],
  count: number,
): string[] {
  if (hashes.length === 0) throw new Error('the search returned no results')
  return hashes.slice(0, count)
}

/** Rare rings by category: many mod kinds, and no base name a patch may change. */
export const TRADE2_FIXTURE_SEARCH = {
  query: {
    status: { option: 'securable' as const },
    filters: {
      type_filters: {
        filters: {
          category: { option: 'accessory.ring' },
          rarity: { option: 'rare' },
        },
      },
    },
  },
  sort: { price: 'asc' },
}

type FetchedBody = {
  result: ({
    listing?: Record<string, unknown> & {
      account?: Record<string, unknown> & { name?: unknown }
    }
  } | null)[]
}

/**
 * Drops what could identify a seller or carries a whisper, and replaces each
 * account name with `SellerN#000N` by order of first appearance.
 */
export function scrubTrade2Fetch(body: Buffer): Buffer {
  const parsed = JSON.parse(body.toString('utf8')) as FetchedBody
  const names = new Map<string, string>()
  for (const result of parsed.result) {
    const listing = result?.listing
    if (listing === undefined) continue
    delete listing.whisper
    delete listing.whisper_token
    delete listing.stash
    const { account } = listing
    if (account === undefined) continue
    delete account.lastCharacterName
    if (typeof account.name === 'string') {
      let alias = names.get(account.name)
      if (alias === undefined) {
        const n = names.size + 1
        alias = `Seller${String(n)}#${String(n).padStart(4, '0')}`
        names.set(account.name, alias)
      }
      account.name = alias
    }
  }
  return Buffer.from(JSON.stringify(parsed))
}

function poe2scoutEntries(): RecordEntry[] {
  const history = { itemId: DIVINE_ITEM_ID, count: 3 }
  return [
    recordEntry(poe2scout, 'leagues', {}, 'poe2scout/leagues.json', {
      trim: trimScoutLeagues,
    }),
    recordEntryAfter(
      poe2scout,
      'categories',
      'leagues',
      scoutLeague,
      'poe2scout/categories.json',
      { trim: trimScoutCategories },
    ),
    recordEntryAfter(
      poe2scout,
      'items',
      'leagues',
      scoutLeague,
      'poe2scout/items.json',
      { trim: trimScoutItems },
    ),
    recordEntryAfter(
      poe2scout,
      'currencies-by-category',
      'leagues',
      leagues => ({ ...scoutLeague(leagues), category: 'currency' }),
      'poe2scout/currencies-currency.json',
      { trim: trimScoutCategoryPage },
    ),
    recordEntryAfter(
      poe2scout,
      'hourly-history',
      'leagues',
      leagues => ({ ...scoutLeague(leagues), ...history }),
      'poe2scout/hourly-history.json',
    ),
    recordEntryAfter(
      poe2scout,
      'daily-history',
      'leagues',
      leagues => ({ ...scoutLeague(leagues), ...history }),
      'poe2scout/daily-history.json',
    ),
    recordEntryAfter(
      poe2scout,
      'snapshot-history',
      'leagues',
      leagues => ({ ...scoutLeague(leagues), count: 3 }),
      'poe2scout/snapshot-history.json',
    ),
  ]
}

export const recordList: readonly RecordEntry[] = [
  recordEntry(poeNinja, 'leagues', {}, 'poe-ninja/leagues.json'),
  recordEntryAfter(
    poeNinja,
    'exchange-overview',
    'leagues',
    leagues => ({ league: currentLeague(leagues), type: 'Currency' as const }),
    'poe-ninja/exchange-currency.json',
    { scrub: trimOverview },
  ),
  recordEntryAfter(
    poeNinja,
    'unique-overview',
    'leagues',
    leagues => ({
      league: currentLeague(leagues),
      type: 'PrecursorTablets' as const,
    }),
    'poe-ninja/unique-precursor-tablets.json',
    { scrub: trimOverview },
  ),
  recordEntry(
    poeNinja,
    'exchange-overview',
    { league: NOT_A_LEAGUE, type: 'Currency' },
    'poe-ninja/exchange-unknown-league.json',
  ),
  recordEntry(gggtracker, 'activity', {}, 'gggtracker/activity.json', {
    scrub: scrubActivityBodies,
  }),
  recordEntry(trade2, 'leagues', {}, 'trade2/leagues.json', {
    trim: body => pinRecordLeague(body, process.env.TRADE2_RECORD_LEAGUE),
  }),
  recordEntryAfter(
    trade2,
    'search',
    'leagues',
    leagues => ({
      league: trade2RecordLeague(leagues.result),
      body: TRADE2_FIXTURE_SEARCH,
    }),
    'trade2/search.json',
  ),
  recordEntryAfter(
    trade2,
    'fetch',
    'search',
    search => ({ queryId: search.id, hashes: firstHashes(search.result, 3) }),
    'trade2/fetch.json',
    { scrub: scrubTrade2Fetch },
  ),
  ...poe2scoutEntries(),
  recordEntryAt(
    ggg,
    'currency-exchange',
    now => ({ hour: lastCompleteHour(now) }),
    'ggg/currency-exchange-hour.json',
    { trim: trimExchangeHour },
  ),
  recordEntryAt(
    ggg,
    'currency-exchange',
    now => ({ hour: currentHour(now) }),
    'ggg/currency-exchange-not-published.json',
    { status: 404 },
  ),
]
