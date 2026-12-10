import {
  createSystemData,
  type PurgeCandidate,
  type PurgeResult,
} from '@poe2/db/system'
import { z } from 'zod'
import { defineJob, type JobContext } from './define.ts'

/** Conversations emptied in one transaction. */
export const PURGE_CHUNK = 100
/** Ids named in one event. */
const EVENT_IDS = 20

const DAY_MS = 86_400_000

export type PurgeJobDeps = {
  findPurgeable(input: {
    before: Date
    graceBefore: Date
  }): Promise<PurgeCandidate[]>
  purge(ids: readonly string[], input: { before: Date }): Promise<PurgeResult>
  now(): number
  chunk: number
}

export function defaultPurgeDeps(db: JobContext['db']): PurgeJobDeps {
  const { retention } = createSystemData(db)
  return {
    findPurgeable: input => retention.findPurgeable(input),
    purge: (ids, input) => retention.purge(ids, input),
    now: () => Date.now(),
    chunk: PURGE_CHUNK,
  }
}

/**
 * Empties conversations whose newest message is older than the retention
 * limit. One that could still get a summary and has none waits until the
 * grace period is over, then goes without one.
 */
export async function purgeConversations(ctx: JobContext, deps: PurgeJobDeps) {
  const { run, logger, signal, settings } = ctx
  const now = deps.now()
  const before = new Date(now - settings.CHAT_RETENTION_DAYS * DAY_MS)
  const graceBefore = new Date(
    now -
      (settings.CHAT_RETENTION_DAYS + settings.CHAT_PURGE_GRACE_DAYS) * DAY_MS,
  )
  const candidates = await deps.findPurgeable({ before, graceBefore })

  const waiting = candidates.filter(
    c => c.eligible && !c.summaryCurrent && !c.pastGrace,
  )
  const unsummarised = candidates.filter(
    c => c.eligible && !c.summaryCurrent && c.pastGrace,
  )
  const ready = candidates.filter(c => !waiting.includes(c))

  if (waiting.length > 0) {
    await run.event('warn', 'purge', 'conversations waiting for a summary', {
      count: waiting.length,
      conversationIds: waiting.slice(0, EVENT_IDS).map(c => c.conversationId),
    })
  }
  if (unsummarised.length > 0) {
    await run.event('warn', 'purge', 'purged without summary', {
      count: unsummarised.length,
      conversationIds: unsummarised
        .slice(0, EVENT_IDS)
        .map(c => c.conversationId),
    })
  }

  let deleted = 0
  let skipped = waiting.length
  const tables: Record<string, number> = {}
  for (let at = 0; at < ready.length; at += deps.chunk) {
    if (signal.aborted) break
    const chunk = ready.slice(at, at + deps.chunk)
    const result = await deps.purge(
      chunk.map(c => c.conversationId),
      { before },
    )
    deleted += result.purged.length
    skipped += result.skipped.length
    for (const [table, count] of Object.entries(result.deleted)) {
      tables[table] = (tables[table] ?? 0) + count
    }
  }

  run.count({ fetched: candidates.length, deleted, skipped })
  await run.event('info', 'purge', 'conversations purged', {
    purged: deleted,
    rows: tables,
  })
  logger.info(
    { fetched: candidates.length, deleted, skipped },
    'conversation purge',
  )
  return { fetched: candidates.length, deleted, skipped, tables }
}

export const purgeConversationsJob = defineJob({
  name: 'purge-conversations',
  description:
    'Empties conversations whose last message is older than the retention limit and keeps their title, costs and summary.',
  data: z.object({}),
  cron: '0 4 * * *',
  handler: (_data, ctx) => purgeConversations(ctx, defaultPurgeDeps(ctx.db)),
})
