import { join } from 'node:path'
import type { z } from 'zod'
import type { SourceAdapter, SourceEndpoints } from './define.ts'
import { gggtracker } from './gggtracker.ts'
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
  /** Relative to the fixtures folder, always written with `/`. */
  file: string
  /** Rewrites each saved response body before the file is kept. */
  scrub?: (body: Buffer) => Buffer
  /**
   * Cuts the recorded body down before it is saved. The result must still
   * match the endpoint's schema; a throw saves nothing.
   */
  trim?: (body: Buffer) => Buffer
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
  { scrub }: Pick<RecordEntry, 'scrub'> = {},
): RecordEntry {
  return { adapter, endpoint, params, file, ...(scrub ? { scrub } : {}) }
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
  { scrub }: Pick<RecordEntry, 'scrub'> = {},
): RecordEntry {
  return {
    adapter,
    endpoint,
    params: undefined,
    after: { endpoint: after, params: params as (data: unknown) => unknown },
    file,
    ...(scrub ? { scrub } : {}),
  }
}

export type EntryParams =
  { ok: true; params: unknown } | { ok: false; reason: string }

/**
 * The params to request an entry with. `recorded` holds, by endpoint, the
 * data that earlier entries of the same adapter recorded.
 */
export function entryParams(
  entry: RecordEntry,
  recorded: ReadonlyMap<string, unknown>,
): EntryParams {
  const { after } = entry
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
  recordEntry(trade2, 'leagues', {}, 'trade2/leagues.json'),
]
