import { join } from 'node:path'
import type { z } from 'zod'
import type { SourceAdapter, SourceEndpoints } from './define.ts'
import { gggtracker } from './gggtracker.ts'
import { poeNinja } from './poe-ninja.ts'

export type RecordEntry = {
  adapter: SourceAdapter
  endpoint: string
  params: unknown
  /** Relative to the fixtures folder, always written with `/`. */
  file: string
  /** Rewrites each saved response body before the file is kept. */
  scrub?: (body: Buffer) => Buffer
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

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

type ActivityPage = { activity?: { type?: unknown; data?: unknown }[] }

/** Replaces every `body_html` of a gggtracker page with a short stand-in. */
export function scrubActivityBodies(body: Buffer): Buffer {
  const page = JSON.parse(body.toString('utf8')) as ActivityPage
  for (const item of page.activity ?? []) {
    const data = item.data
    if (data === null || typeof data !== 'object' || !('body_html' in data)) {
      continue
    }
    const post = data as Record<string, unknown>
    post.body_html =
      item.type === 'forum_post'
        ? activityStandIn(String(post.thread_title), String(post.id))
        : OTHER_STAND_IN
  }
  return Buffer.from(JSON.stringify(page))
}

export const OTHER_STAND_IN = 'Synthetic.'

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

export const recordList: readonly RecordEntry[] = [
  recordEntry(poeNinja, 'leagues', {}, 'poe-ninja/leagues.json'),
  recordEntry(gggtracker, 'activity', {}, 'gggtracker/activity.json', {
    scrub: scrubActivityBodies,
  }),
]
