import { parseGameVersion, type GameVersionKind } from '@poe2/core'
import {
  isForumPostItem,
  type ActivityItem,
  type ForumPost,
} from '@poe2/sources'

/** Forum ids of the PoE2 patch-notes forums. A new one is added here only. */
export const PATCH_NOTE_FORUMS: ReadonlySet<number> = new Set([2212])

export const ACCEPTED_HOSTS: ReadonlySet<string> = new Set([
  'www.pathofexile.com',
  'pathofexile.com',
  'www.pathofexile2.com',
  'pathofexile2.com',
])

/**
 * The first forum-2212 thread opened on or after the first-run floor,
 * 2026-05-01. Thread ids grow with time, so a lower id is a thread opened
 * before the floor.
 */
export const FLOOR_THREAD_ID = 3930451

const EARLIEST_NOTE_TIME = Date.parse('2024-12-01T00:00:00Z')
const DAY_MS = 24 * 60 * 60 * 1000

/** A note time from 2024-12-01 (PoE2 early access) up to a day from now. */
export function isNoteTime(time: Date, now: Date): boolean {
  const at = time.getTime()
  return at >= EARLIEST_NOTE_TIME && at <= now.getTime() + DAY_MS
}

const CONSOLE_WORDS = ['xbox', 'playstation', 'console']

export function isPatchNoteForum(forumId: number, forumName: string): boolean {
  if (PATCH_NOTE_FORUMS.has(forumId)) return true
  const name = forumName.toLowerCase()
  return (
    name.includes('patch notes') &&
    !CONSOLE_WORDS.some(word => name.includes(word))
  )
}

export type PatchNoteTitle = {
  label: string
  version: string
  kind: GameVersionKind
  confirms: boolean
}

type TitleRead = { title: PatchNoteTitle } | { skip: 'title' | 'unparsable' }

const TOKEN = String.raw`(\d+(?:\.\d+){1,3}[a-z]?)(?=\s|$)`
const PLAIN_TITLE = new RegExp(`^${TOKEN}`, 'i')
const CONTENT_UPDATE_TITLE = new RegExp(`^Content Update ${TOKEN}`, 'i')
const CONFIRMING_REST = /^patch notes(?: \(restartless\))?$/i
const DASH = /^[—–-]/

function readTitle(raw: string): TitleRead {
  const title = raw.trim().replace(/\s+/g, ' ')
  const plain = PLAIN_TITLE.exec(title)
  const update = plain === null ? CONTENT_UPDATE_TITLE.exec(title) : null
  const match = plain ?? update
  const label = match?.[1]?.toLowerCase()
  if (match === null || label === undefined) return { skip: 'title' }
  if (Number(label.split('.')[0]) > 2) return { skip: 'title' }
  let parsed
  try {
    parsed = parseGameVersion(title)
  } catch {
    return { skip: 'unparsable' }
  }
  const rest = title.slice(match[0].length).trim()
  const confirmingShape =
    plain !== null ? CONFIRMING_REST.test(rest) : rest === '' || DASH.test(rest)
  return {
    title: {
      label,
      version: parsed.version,
      kind: parsed.kind,
      confirms: parsed.kind === 'release' && confirmingShape,
    },
  }
}

/**
 * The patch-note label, version and kind a forum thread title names, or null
 * when the title is not a PoE2 patch note or names two versions.
 */
export function matchPatchNoteTitle(title: string): PatchNoteTitle | null {
  const read = readTitle(title)
  return 'title' in read ? read.title : null
}

export type PatchNotePost = { post: ForumPost; title: PatchNoteTitle }

export type SkipReason =
  'type' | 'forum' | 'host' | 'old-thread' | 'title' | 'unparsable'

export type Classified = { note: PatchNotePost } | { skip: SkipReason }

export function classifyPost(item: ActivityItem): Classified {
  if (!isForumPostItem(item)) return { skip: 'type' }
  const post = item.data
  if (!isPatchNoteForum(post.forum_id, post.forum_name)) {
    return { skip: 'forum' }
  }
  if (!ACCEPTED_HOSTS.has(post.host)) return { skip: 'host' }
  if (post.thread_id < FLOOR_THREAD_ID) return { skip: 'old-thread' }
  const read = readTitle(post.thread_title)
  return 'title' in read ? { note: { post, title: read.title } } : read
}
