import { findDocsByKeys, runHealth, type Db } from '@poe2/db'
import { gggtracker, isForumPostItem, type ActivityItem } from '@poe2/sources'
import { z } from 'zod'
import { defineJob, type JobContext } from '../define.ts'
import {
  classifyPost,
  isNoteTime,
  type PatchNotePost,
  type SkipReason,
} from './rules.ts'
import {
  MAX_PAGES,
  pagingSince,
  pagingStop,
  selectNotes,
  threadKey,
  type StoredNote,
} from './select.ts'
import {
  PATCH_NOTE_SOURCE,
  PatchNoteStoreError,
  PatchNoteVersionError,
  storePatchNote,
  type PatchNote,
} from './store.ts'

export const PATCH_NOTES_JOB = 'patch-notes'

/** About six times the largest note seen (154 KB of HTML). */
export const MAX_FEED_BODY_CHARS = 1_000_000

export type FeedOptions = {
  now?: Date
  maxPages?: number
}

export type FeedResult = {
  pages: number
  fetched: number
  inserted: number
  updated: number
  unchanged: number
}

type ReadItem = { item: ActivityItem; fetchedAt: Date }

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new Error('the patch-notes run was stopped', {
      cause: signal.reason,
    })
  }
}

async function lastSuccessStart(db: Db, now: Date): Promise<Date | null> {
  const health = await runHealth(db, {
    now,
    job: PATCH_NOTES_JOB,
    source: gggtracker.name,
  })
  const row = health.find(entry => entry.dataset === 'activity')
  return row?.lastSuccess?.startedAt ?? null
}

async function readPages(
  ctx: JobContext,
  since: Date,
  maxPages: number,
): Promise<{ items: ReadItem[]; pages: number; firstHash: string | null }> {
  const items: ReadItem[] = []
  const seenCursors = new Set<string>()
  let firstHash: string | null = null
  let next: string | undefined
  for (let page = 1; ; page += 1) {
    throwIfAborted(ctx.signal)
    const result = await ctx.sources.fetch(
      gggtracker,
      'activity',
      next === undefined ? {} : { next },
    )
    const hash = await ctx.rawStore.put(
      gggtracker.name,
      'activity',
      null,
      result.body,
      { contentType: 'application/json' },
    )
    firstHash ??= hash
    const times = result.data.activity
      .filter(isForumPostItem)
      .map(item => Date.parse(item.data.time))
    await ctx.run.event('info', 'page', `page ${String(page)} read`, {
      page,
      hash,
      items: result.data.activity.length,
      oldest:
        times.length === 0 ? null : new Date(Math.min(...times)).toISOString(),
    })
    for (const item of result.data.activity) {
      items.push({ item, fetchedAt: result.fetchedAt })
    }
    const decision = pagingStop(result.data, {
      since,
      seenCursors,
      pageCount: page,
      maxPages,
    })
    if (decision === 'stop' || typeof result.data.next !== 'string') {
      return { items, pages: page, firstHash }
    }
    next = result.data.next
    seenCursors.add(next)
  }
}

function storedNote(meta: Record<string, unknown>): StoredNote {
  return {
    postId: typeof meta.postId === 'number' ? meta.postId : null,
    via: meta.via === 'paste' ? 'paste' : 'gggtracker',
    pinned: meta.pinned === true,
  }
}

function isControl(char: string): boolean {
  const code = char.charCodeAt(0)
  return (
    (code < 0x20 && char !== '\t' && char !== '\n' && char !== '\r') ||
    code === 0x7f
  )
}

function withoutControls(text: string): string {
  return Array.from(text)
    .filter(char => !isControl(char))
    .join('')
}

function feedNote({ post, title }: PatchNotePost, fetchedAt: Date): PatchNote {
  if (post.body_html.length > MAX_FEED_BODY_CHARS) {
    throw new PatchNoteStoreError(
      `the body is over ${String(MAX_FEED_BODY_CHARS)} characters`,
    )
  }
  return {
    threadId: post.thread_id,
    host: post.host,
    title: withoutControls(post.thread_title),
    match: title,
    time: new Date(post.time),
    dateOnly: false,
    poster: withoutControls(post.poster),
    postId: post.id,
    via: 'gggtracker',
    forumId: post.forum_id,
    forumName: withoutControls(post.forum_name),
    pinned: false,
    format: 'html',
    body: withoutControls(post.body_html),
    fetchedAt,
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function failure(failed: number[], refused: string[]): Error | null {
  const versions = [...new Set(refused)].join(', ')
  const dates =
    refused.length > 0
      ? `the confirmed release date of ${versions} was refused; fix it with pnpm game-version:set`
      : ''
  if (failed.length > 0) {
    const posts = `post ${failed.map(String).join(', ')} could not be stored (see the run's store events)`
    return new PatchNoteStoreError(dates === '' ? posts : `${posts}; ${dates}`)
  }
  return dates === '' ? null : new PatchNoteVersionError(dates)
}

const WARNED: ReadonlySet<SkipReason> = new Set(['host', 'unparsable'])

/** Reads gggtracker back to the last success (or the floor) and stores the PoE2 patch notes. */
export async function runPatchNoteFeed(
  ctx: JobContext,
  { now = new Date(), maxPages = MAX_PAGES }: FeedOptions = {},
): Promise<FeedResult> {
  const since = pagingSince({
    lastSuccessStart: await lastSuccessStart(ctx.db, now),
  })
  const { items, pages, firstHash } = await readPages(ctx, since, maxPages)
  throwIfAborted(ctx.signal)

  const posts: PatchNotePost[] = []
  const fetchedAtByPost = new Map<number, Date>()
  for (const { item, fetchedAt } of items) {
    const classified = classifyPost(item)
    if ('note' in classified) {
      const { post } = classified.note
      if (!isNoteTime(new Date(post.time), now)) {
        await ctx.run.event(
          'warn',
          'classify',
          `post ${String(post.id)} skipped: time`,
          { post: post.id, thread: post.thread_id, time: post.time },
        )
        continue
      }
      posts.push(classified.note)
      fetchedAtByPost.set(post.id, fetchedAt)
    } else if (WARNED.has(classified.skip) && isForumPostItem(item)) {
      await ctx.run.event(
        'warn',
        'classify',
        `post ${String(item.data.id)} skipped: ${classified.skip}`,
        {
          post: item.data.id,
          thread: item.data.thread_id,
          host: item.data.host,
        },
      )
    }
  }

  const keys = [...new Set(posts.map(note => threadKey(note.post.thread_id)))]
  const stored = new Map(
    (await findDocsByKeys(ctx.db, PATCH_NOTE_SOURCE, keys)).map(row => [
      row.sourceKey,
      storedNote(row.meta),
    ]),
  )
  const { notes } = selectNotes(posts, stored)

  const outcomes = { inserted: 0, updated: 0, unchanged: 0 }
  const refused: string[] = []
  const failed: number[] = []
  for (const note of notes) {
    throwIfAborted(ctx.signal)
    const fetchedAt = fetchedAtByPost.get(note.post.id) ?? now
    try {
      const result = await storePatchNote(ctx.db, feedNote(note, fetchedAt), {
        log: ctx.logger,
        run: ctx.run,
      })
      outcomes[result.outcome] += 1
      if (result.versionRefused !== null) refused.push(result.versionRefused)
    } catch (error) {
      throwIfAborted(ctx.signal)
      failed.push(note.post.id)
      await ctx.run.event(
        'error',
        'store',
        `post ${String(note.post.id)} was not stored: ${errorText(error)}`,
        { post: note.post.id, thread: note.post.thread_id },
      )
    }
  }

  const upserted = outcomes.inserted + outcomes.updated
  ctx.run.count({
    fetched: items.length,
    upserted,
    skipped: items.length - upserted,
  })
  if (firstHash !== null) ctx.run.setRawHash(firstHash)
  const problem = failure(failed, refused)
  if (problem !== null) throw problem
  return { pages, fetched: items.length, ...outcomes }
}

export const patchNotes = defineJob({
  name: PATCH_NOTES_JOB,
  description:
    'Stores the PoE2 patch notes GGG posts, read from the gggtracker activity feed.',
  data: z.object({}),
  cron: '17 * * * *',
  source: gggtracker.name,
  dataset: 'activity',
  retry: { retryLimit: 0, expireInSeconds: 1800 },
  handler: (_data, ctx) => runPatchNoteFeed(ctx),
})
