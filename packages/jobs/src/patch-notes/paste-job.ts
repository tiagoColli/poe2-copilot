import { z } from 'zod'
import { defineJob, type JobContext } from '../define.ts'
import { digestKey } from '../run-key.ts'
import { ACCEPTED_HOSTS, matchPatchNoteTitle } from './rules.ts'
import {
  PatchNoteVersionError,
  storePatchNote,
  type StoredPatchNote,
} from './store.ts'

export const PATCH_NOTES_PASTE_JOB = 'patch-notes-paste'

export const pasteData = z.object({
  rawHash: z.string().regex(/^[0-9a-f]{64}$/),
  format: z.enum(['html', 'markdown']),
  threadId: z.number().int().positive(),
  host: z.string().refine(host => ACCEPTED_HOSTS.has(host), 'not a GGG host'),
  title: z.string().min(1),
  date: z.iso.datetime({ offset: true }),
  dateOnly: z.boolean(),
  replace: z.boolean(),
})

export type PasteData = z.output<typeof pasteData>

export type PasteResult = Pick<StoredPatchNote, 'outcome' | 'docId'>

/** Stores a note a person handed over, read back from the raw store. */
export async function storePastedNote(
  data: PasteData,
  ctx: JobContext,
): Promise<PasteResult> {
  const match = matchPatchNoteTitle(data.title)
  if (match === null) {
    throw new Error(`not a PoE2 patch-note title: ${data.title}`)
  }
  const body = (await ctx.rawStore.get(data.rawHash)).toString('utf8')
  ctx.run.protect(body)
  ctx.run.setRawHash(data.rawHash)
  ctx.run.setLabel(match.label)
  const stored = await storePatchNote(
    ctx.db,
    {
      threadId: data.threadId,
      host: data.host,
      title: data.title,
      match,
      time: new Date(data.date),
      dateOnly: data.dateOnly,
      poster: null,
      postId: null,
      via: 'paste',
      forumId: null,
      forumName: null,
      pinned: data.replace,
      format: data.format,
      body,
      fetchedAt: new Date(),
    },
    { log: ctx.logger, run: ctx.run },
  )
  ctx.run.count({
    fetched: 1,
    upserted: stored.outcome === 'unchanged' ? 0 : 1,
    skipped: stored.outcome === 'unchanged' ? 1 : 0,
  })
  if (stored.versionRefused !== null) {
    throw new PatchNoteVersionError(
      `the note was stored, but the confirmed release date of ${stored.versionRefused} was refused; fix it with pnpm game-version:set`,
    )
  }
  return { outcome: stored.outcome, docId: stored.docId }
}

/** Queued by the admin panel; the Fly worker leaves it alone (`JOBS_DISABLED`): its disk holds no raw store. `pnpm patch-note:add` runs it in its own process. */
export const patchNotesPaste = defineJob({
  name: PATCH_NOTES_PASTE_JOB,
  description: 'Stores a PoE2 patch note pasted by hand.',
  data: pasteData,
  source: 'manual',
  dataset: 'patch-note',
  retry: { retryLimit: 0 },
  runKey: data =>
    digestKey([
      data.rawHash,
      data.format,
      data.threadId,
      data.host,
      data.title,
      data.date,
      data.dateOnly,
      data.replace,
    ]),
  handler: storePastedNote,
})
