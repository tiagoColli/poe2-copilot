import { formatIssuePath, type SourceEndpoints } from '@poe2/sources'
import {
  poe2scoutBackfill,
  poeNinjaBackfill,
  type BackfillSourceName,
} from '@poe2/sources/backfill'
import type { z } from 'zod'

export type ReadResult =
  { ok: true; value: unknown } | { ok: false; reason: string }

export type Child = { id: string; category?: string }

export type Children =
  { ok: true; ids: Child[]; withoutId: number } | { ok: false; reason: string }

const endpointsOf: Record<BackfillSourceName, SourceEndpoints> = {
  'poe-ninja': poeNinjaBackfill.endpoints,
  poe2scout: poe2scoutBackfill.endpoints,
}

const LISTS = new Set(['leagues', 'items'])
const DAY = /^\d{4}-\d{2}-\d{2}/
const FIRST_DAY = '2024-12-06'

function calendarDay(time: string): string | undefined {
  const day = DAY.exec(time)?.[0]
  if (day === undefined) return undefined
  const parsed = new Date(`${day}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === day
    ? day
    : undefined
}

function schemaOf(source: BackfillSourceName, kind: string): z.ZodType {
  const endpoints = endpointsOf[source]
  const endpoint = Object.hasOwn(endpoints, kind) ? endpoints[kind] : undefined
  if (endpoint === undefined) {
    throw new Error(`backfill: ${source} has no endpoint ${kind}`)
  }
  return endpoint.response
}

function parse(
  source: BackfillSourceName,
  kind: string,
  value: unknown,
): ReadResult {
  const parsed = schemaOf(source, kind).safeParse(value)
  if (parsed.success) return { ok: true, value: parsed.data }
  const [issue] = parsed.error.issues
  return {
    ok: false,
    reason:
      issue === undefined
        ? 'does not match its schema'
        : `does not match its schema at ${formatIssuePath(issue.path)}: ${issue.message}`,
  }
}

function unknownLeague(
  source: BackfillSourceName,
  kind: string,
  value: unknown,
): string | undefined {
  if (source !== 'poe-ninja') return undefined
  if (kind === 'exchange-overview') {
    const { core, lines, items } =
      poeNinjaBackfill.endpoints['exchange-overview'].response.parse(value)
    if (core.items.length === 0 || Object.keys(core.rates).length === 0) {
      return 'unknown league'
    }
    if (lines.length > 0 && items.length === 0) return 'lines without items'
  }
  if (kind === 'unique-overview') {
    const { core } =
      poeNinjaBackfill.endpoints['unique-overview'].response.parse(value)
    if (core === undefined) return 'unknown league'
  }
  return undefined
}

/**
 * Whether stored (or freshly fetched) bytes are a finished answer: JSON that
 * matches the kind's schema and is not poe.ninja's unknown-league answer or
 * an empty list.
 */
export function readStored(
  source: BackfillSourceName,
  kind: string,
  bytes: Uint8Array,
): ReadResult {
  let json: unknown
  try {
    json = JSON.parse(Buffer.from(bytes).toString('utf8'))
  } catch {
    return { ok: false, reason: 'not JSON' }
  }
  if (LISTS.has(kind) && Array.isArray(json) && json.length === 0) {
    return { ok: false, reason: 'empty list' }
  }
  const parsed = parse(source, kind, json)
  if (!parsed.ok) return parsed
  const reason = unknownLeague(source, kind, parsed.value)
  return reason === undefined ? parsed : { ok: false, reason }
}

function unique(ids: Child[]): Child[] {
  const seen = new Set<string>()
  return ids.filter(({ id }) => {
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

const done: Children = { ok: true, ids: [], withoutId: 0 }

function nextPage(value: unknown, before: string | undefined): Children {
  const { DailyStats, HasMore } =
    poe2scoutBackfill.endpoints['daily-history'].response.parse(value)
  if (!HasMore) return done
  if (DailyStats.length === 0) {
    return { ok: false, reason: 'no progress: more pages but no dated days' }
  }
  const days: string[] = []
  for (const { Time } of DailyStats) {
    const day = calendarDay(Time)
    if (day === undefined) {
      return { ok: false, reason: `no progress: ${Time} is not a date` }
    }
    days.push(day)
  }
  const earliest = days.reduce((a, b) => (b < a ? b : a))
  if (earliest < FIRST_DAY) {
    return {
      ok: false,
      reason: `no progress: next page would end at ${earliest}, before ${FIRST_DAY}`,
    }
  }
  if (before !== undefined && earliest >= before) {
    return {
      ok: false,
      reason: `no progress: next page would end before ${earliest}, not earlier than ${before}`,
    }
  }
  return { ok: true, ids: [{ id: earliest }], withoutId: 0 }
}

/**
 * The requests one stored answer leads to: league names, overview item ids,
 * poe2scout items with their category, or the next daily history page's end
 * day (`before` is the end day of the page `value` came from).
 */
export function childIds(
  source: BackfillSourceName,
  kind: string,
  value: unknown,
  before?: string,
): Children {
  if (source === 'poe-ninja') {
    const endpoints = poeNinjaBackfill.endpoints
    switch (kind) {
      case 'leagues':
        return {
          ok: true,
          ids: unique(
            endpoints.leagues.response.parse(value).map(({ id }) => ({ id })),
          ),
          withoutId: 0,
        }
      case 'exchange-overview': {
        const { items } = endpoints['exchange-overview'].response.parse(value)
        const ids = items.flatMap(({ detailsId }) =>
          detailsId === undefined || detailsId === ''
            ? []
            : [{ id: detailsId }],
        )
        return {
          ok: true,
          ids: unique(ids),
          withoutId: items.length - ids.length,
        }
      }
      case 'unique-overview': {
        const { lines } = endpoints['unique-overview'].response.parse(value)
        return {
          ok: true,
          ids: unique(lines.map(({ id }) => ({ id: String(id) }))),
          withoutId: 0,
        }
      }
      default:
        return done
    }
  }
  const endpoints = poe2scoutBackfill.endpoints
  switch (kind) {
    case 'leagues':
      return {
        ok: true,
        ids: unique(
          endpoints.leagues.response.parse(value).map(({ Value }) => ({
            id: Value,
          })),
        ),
        withoutId: 0,
      }
    case 'items':
      return {
        ok: true,
        ids: unique(
          endpoints.items.response
            .parse(value)
            .map(({ ItemId, CategoryApiId }) => ({
              id: String(ItemId),
              category: CategoryApiId,
            })),
        ),
        withoutId: 0,
      }
    case 'daily-history':
      return nextPage(value, before)
    default:
      return done
  }
}
