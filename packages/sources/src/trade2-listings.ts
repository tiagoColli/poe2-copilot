import type { Listing, ListingSearch } from '@poe2/core'
import { z } from 'zod'
import type { Sources } from './sources.ts'
import { trade2 } from './trade2.ts'
import { toListing } from './trade2-listing.ts'

export const SEARCH_MEMO_TTL_MS = 300_000
export const SEARCH_MEMO_MAX = 100
const FETCH_CHUNK = 10

export type Trade2Sources = Pick<Sources<'trade2'>, 'fetch'>

export type Trade2Search = {
  readonly queryId: string
  readonly hashes: readonly string[]
  readonly total: number
  readonly instantBuyout: boolean
  readonly cache: 'hit' | 'miss'
}

export type Trade2ListingSearch = ListingSearch & {
  readonly queryId: string
  readonly hashes: readonly string[]
  readonly cache: 'hit' | 'miss'
}

type SearchParams = z.input<typeof trade2.endpoints.search.params>
type Clock = { now?: () => number }
type Entry = {
  queryId: string
  hashes: readonly string[]
  total: number
  at: number
}

const memos = new WeakMap<object, Map<string, Entry>>()

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  )
}

/** JSON with object keys sorted at every depth; arrays keep their order. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    isPlainObject(inner)
      ? Object.fromEntries(
          Object.entries(inner).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : inner,
  )
}

function remembered(
  memo: Map<string, Entry> | undefined,
  key: string,
  nowMs: number,
): Entry | undefined {
  const entry = memo?.get(key)
  if (memo === undefined || entry === undefined) return undefined
  if (nowMs - entry.at < SEARCH_MEMO_TTL_MS) return entry
  memo.delete(key)
  return undefined
}

function remember(sources: object, key: string, entry: Entry): void {
  const memo = memos.get(sources) ?? new Map<string, Entry>()
  memos.set(sources, memo)
  memo.delete(key)
  memo.set(key, entry)
  while (memo.size > SEARCH_MEMO_MAX) {
    const oldest = memo.keys().next()
    if (oldest.done === true) break
    memo.delete(oldest.value)
  }
}

/**
 * Runs a trade2 search. The same league and body on the same `sources`
 * within 5 minutes is answered from memory, with no request.
 */
export async function searchTrade2(
  sources: Trade2Sources,
  params: SearchParams,
  { now = Date.now }: Clock = {},
): Promise<Trade2Search> {
  const parsed = trade2.endpoints.search.params.parse(params)
  const instantBuyout = parsed.body.query.status.option === 'securable'
  const key = `${parsed.league}\u0000${canonicalJson(parsed.body)}`
  const hit = remembered(memos.get(sources), key, now())
  if (hit !== undefined) {
    const { queryId, hashes, total } = hit
    return { queryId, hashes, total, instantBuyout, cache: 'hit' }
  }
  const { data } = await sources.fetch(trade2, 'search', parsed)
  const entry = {
    queryId: data.id,
    hashes: data.result,
    total: data.total,
    at: now(),
  }
  remember(sources, key, entry)
  return {
    queryId: entry.queryId,
    hashes: entry.hashes,
    total: entry.total,
    instantBuyout,
    cache: 'miss',
  }
}

/**
 * Fetches the listings of `hashes` 10 at a time, one request after another,
 * in the site's order. Delisted results are left out; any failed chunk
 * fails the call.
 */
export async function fetchTrade2Listings(
  sources: Trade2Sources,
  { queryId, hashes }: { queryId: string; hashes: readonly string[] },
): Promise<Listing[]> {
  const listings: Listing[] = []
  for (let at = 0; at < hashes.length; at += FETCH_CHUNK) {
    const chunk = hashes.slice(at, at + FETCH_CHUNK)
    const { data } = await sources.fetch(trade2, 'fetch', {
      queryId,
      hashes: chunk,
    })
    for (const result of data.result) {
      if (result !== null) listings.push(toListing(result))
    }
  }
  return listings
}

const limitOf = z.number().int().min(1).max(100)

/** Searches, then fetches the listings of the first `limit` results (20 by default). */
export async function searchListings(
  sources: Trade2Sources,
  { league, body, limit = 20 }: SearchParams & { limit?: number },
  clock: Clock = {},
): Promise<Trade2ListingSearch> {
  const count = limitOf.parse(limit)
  const search = await searchTrade2(sources, { league, body }, clock)
  const wanted = search.hashes.slice(0, count)
  const listings =
    search.total === 0 || wanted.length === 0
      ? []
      : await fetchTrade2Listings(sources, {
          queryId: search.queryId,
          hashes: wanted,
        })
  return {
    total: search.total,
    instantBuyout: search.instantBuyout,
    listings,
    queryId: search.queryId,
    hashes: search.hashes,
    cache: search.cache,
  }
}
