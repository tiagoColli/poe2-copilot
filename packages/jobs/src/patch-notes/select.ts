import { isForumPostItem, type ActivityItem } from '@poe2/sources'
import type { PatchNotePost } from './rules.ts'

const DAY_MS = 86_400_000

export const FLOOR = new Date('2026-05-01T00:00:00Z')
export const OVERLAP_MS = 14 * DAY_MS
export const REPLY_MARGIN_MS = 7 * DAY_MS
export const MAX_PAGES = 200

export class PatchNoteFeedError extends Error {
  override name = 'PatchNoteFeedError'
}

export type StoredNote = {
  postId: number | null
  via: 'gggtracker' | 'paste'
  pinned: boolean
}

export type Selection = {
  notes: PatchNotePost[]
  skipped: { reply: number; pinned: number }
}

export function threadKey(threadId: number): string {
  return `thread:${String(threadId)}`
}

function byTimeThenId(a: PatchNotePost, b: PatchNotePost): number {
  return (
    Date.parse(a.post.time) - Date.parse(b.post.time) || a.post.id - b.post.id
  )
}

/**
 * The opening post of each thread, oldest first. Every other post of a
 * thread is a reply; so is a post newer than the stored one of its thread.
 */
export function selectNotes(
  posts: readonly PatchNotePost[],
  stored: ReadonlyMap<string, StoredNote>,
): Selection {
  const threads = new Map<number, Map<number, PatchNotePost>>()
  for (const note of posts) {
    const thread =
      threads.get(note.post.thread_id) ?? new Map<number, PatchNotePost>()
    thread.set(note.post.id, note)
    threads.set(note.post.thread_id, thread)
  }
  const skipped = { reply: 0, pinned: 0 }
  const notes: PatchNotePost[] = []
  for (const [threadId, thread] of threads) {
    const [first, ...replies] = [...thread.values()].sort(
      (a, b) => a.post.id - b.post.id,
    )
    if (first === undefined) continue
    skipped.reply += replies.length
    const row = stored.get(threadKey(threadId))
    if (row?.pinned === true) {
      skipped.pinned += 1
    } else if (typeof row?.postId === 'number' && row.postId < first.post.id) {
      skipped.reply += 1
    } else {
      notes.push(first)
    }
  }
  return { notes: notes.sort(byTimeThenId), skipped }
}

/** Where a run starts reading back: the last success minus the overlap, never before the floor. */
export function pagingSince({
  lastSuccessStart,
  floor = FLOOR,
  overlapMs = OVERLAP_MS,
}: {
  lastSuccessStart: Date | null
  floor?: Date
  overlapMs?: number
}): Date {
  if (lastSuccessStart === null) return floor
  return new Date(
    Math.max(floor.getTime(), lastSuccessStart.getTime() - overlapMs),
  )
}

export type ActivityPage = {
  activity: readonly ActivityItem[]
  next?: string | null | undefined
}

/** Whether to read the page after `page`. `pageCount` counts `page`. */
export function pagingStop(
  page: ActivityPage,
  {
    since,
    seenCursors,
    pageCount,
    maxPages = MAX_PAGES,
    replyMarginMs = REPLY_MARGIN_MS,
  }: {
    since: Date
    seenCursors: ReadonlySet<string>
    pageCount: number
    maxPages?: number
    replyMarginMs?: number
  },
): 'continue' | 'stop' {
  if (page.activity.length === 0) return 'stop'
  if (page.next === undefined || page.next === null) return 'stop'
  const times = page.activity
    .filter(isForumPostItem)
    .map(item => Date.parse(item.data.time))
  if (
    times.length > 0 &&
    Math.min(...times) < since.getTime() - replyMarginMs
  ) {
    return 'stop'
  }
  if (seenCursors.has(page.next)) {
    throw new PatchNoteFeedError(
      'gggtracker paging returned the same cursor twice',
    )
  }
  if (pageCount >= maxPages) {
    throw new PatchNoteFeedError(
      `gggtracker paging passed ${String(maxPages)} pages before ${since.toISOString()}`,
    )
  }
  return 'continue'
}
