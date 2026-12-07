import type { Logger } from '@poe2/core'
import {
  ensureGameVersion,
  findDocsByKeys,
  findGameVersion,
  ReferenceDataError,
  upsertDoc,
  type Db,
  type UpsertDocResult,
} from '@poe2/db'
import type { ChildRunLog } from '../run-log.ts'
import { htmlToMarkdown } from './html.ts'
import type { PatchNoteTitle } from './rules.ts'
import { threadKey } from './select.ts'

export const PATCH_NOTE_SOURCE = 'poe-forum'

export class PatchNoteVersionError extends Error {
  override name = 'PatchNoteVersionError'
}

export class PasteRefusedError extends Error {
  override name = 'PasteRefusedError'
}

export class PatchNoteStoreError extends Error {
  override name = 'PatchNoteStoreError'
}

const PASTE_REFUSED =
  'the feed already stored this note; pass --replace to keep your text'

export type PatchNote = {
  threadId: number
  host: string
  title: string
  match: PatchNoteTitle
  /** The post time, or the pasted date. */
  time: Date
  /** A pasted date with no time: the version date it gives is an estimate. */
  dateOnly: boolean
  poster: string | null
  postId: number | null
  via: 'gggtracker' | 'paste'
  forumId: number | null
  forumName: string | null
  /** A paste with `--replace`: the feed leaves the row alone. */
  pinned: boolean
  format: 'html' | 'markdown'
  body: string
  fetchedAt: Date
}

export type StoredPatchNote = {
  outcome: UpsertDocResult['outcome']
  docId: string
  /** The version the doc is linked to, or null when it is not stored yet. */
  gameVersion: string | null
  /** The version whose confirmed date was refused, if any. */
  versionRefused: string | null
}

type StoreContext = {
  log: Logger
  run: Pick<ChildRunLog, 'event' | 'protect'>
}

export function threadUrl(host: string, threadId: number): string {
  return `https://${host}/forum/view-thread/${String(threadId)}`
}

async function storedVersion(db: Db, version: string): Promise<string | null> {
  try {
    return (await findGameVersion(db, version)).version
  } catch (error) {
    if (error instanceof ReferenceDataError) return null
    throw error
  }
}

async function linkVersion(
  db: Db,
  note: PatchNote,
  { log, run }: StoreContext,
): Promise<{ gameVersion: string | null; versionRefused: string | null }> {
  const { version, label, confirms } = note.match
  if (confirms) {
    try {
      const { gameVersion } = await ensureGameVersion(db, label, {
        releasedAt: note.time,
        estimated: note.dateOnly,
        log,
      })
      return { gameVersion: gameVersion.version, versionRefused: null }
    } catch (error) {
      if (!(error instanceof ReferenceDataError)) throw error
      await run.event(
        'error',
        'version',
        `the release date of ${version} was refused: ${error.message}; fix it with pnpm game-version:set`,
        { version, label, thread: note.threadId },
      )
      return {
        gameVersion: await storedVersion(db, version),
        versionRefused: version,
      }
    }
  }
  const gameVersion = await storedVersion(db, version)
  if (gameVersion === null) {
    await run.event('warn', 'version', `version ${version} not stored yet`, {
      version,
      label,
      thread: note.threadId,
    })
  }
  return { gameVersion, versionRefused: null }
}

/** Refuses a plain paste over a note the feed stored. */
export async function refusePasteOverFeed(
  db: Db,
  threadId: number,
): Promise<void> {
  const [row] = await findDocsByKeys(db, PATCH_NOTE_SOURCE, [
    threadKey(threadId),
  ])
  if (row?.meta.via === 'gggtracker') throw new PasteRefusedError(PASTE_REFUSED)
}

/** Whether a paste keeps a pin: refused over a feed row without one, and a pinned paste stays pinned. */
async function pastePinned(db: Db, note: PatchNote): Promise<boolean> {
  const [row] = await findDocsByKeys(db, PATCH_NOTE_SOURCE, [
    threadKey(note.threadId),
  ])
  if (!note.pinned && row?.meta.via === 'gggtracker') {
    throw new PasteRefusedError(PASTE_REFUSED)
  }
  return note.pinned || (row?.meta.via === 'paste' && row.meta.pinned === true)
}

/** Stores one patch note as a `docs` row, linked to its game version. */
export async function storePatchNote(
  db: Db,
  note: PatchNote,
  context: StoreContext,
): Promise<StoredPatchNote> {
  const pinned =
    note.via === 'paste' ? await pastePinned(db, note) : note.pinned
  const body = note.format === 'html' ? htmlToMarkdown(note.body) : note.body
  if (note.via === 'paste' && note.format === 'html') context.run.protect(body)
  const { gameVersion, versionRefused } = await linkVersion(db, note, context)
  const { doc, outcome } = await upsertDoc(db, {
    kind: 'patch_note',
    source: PATCH_NOTE_SOURCE,
    sourceKey: threadKey(note.threadId),
    title: note.title,
    url: threadUrl(note.host, note.threadId),
    author: note.poster,
    language: 'en',
    gameVersion,
    publishedAt: note.time,
    fetchedAt: note.fetchedAt,
    body,
    meta: {
      postId: note.postId,
      via: note.via,
      forumId: note.forumId,
      forumName: note.forumName,
      label: note.match.label,
      pinned,
    },
  })
  return { outcome, docId: doc.id, gameVersion, versionRefused }
}
