import { createSystemData, type SummaryToReview } from '@poe2/db/system'
import { createUserData, type MemoryRow } from '@poe2/db/chat'
import type {
  ApplyReviewInput,
  ApplyReviewResult,
  ReviewChange,
} from '@poe2/db/system'
import {
  proposeMemories,
  reviewProposals,
  type EntryView,
  type MemoryPort,
} from '@poe2/model/memory'
import type { JobContext } from '../define.ts'
import { userTextOf, type PathMessage } from './user-text.ts'

/** Summaries one run reviews, oldest first. */
export const MEMORY_REVIEW_BATCH = 10
/** Both calls of one review together. */
export const REVIEW_TIMEOUT_MS = 90_000

const MEMORY_MAX_OUTPUT_TOKENS = 800

export type MemoryReviewDeps = {
  findToReview(input: {
    limit: number
    perUserPerDay: number
    now: Date
  }): Promise<SummaryToReview[]>
  previousCoveredUntil(input: {
    conversationId: string
    before: string
  }): Promise<string | undefined>
  messageIdsAfter(input: {
    conversationId: string
    userId: string
    after: string
  }): Promise<Set<string>>
  recordFailure(input: SummaryToReview): Promise<unknown>
  apply(input: ApplyReviewInput): Promise<ApplyReviewResult>
  /** The user's current path, read as its owner. */
  readPath(
    userId: string,
    conversationId: string,
  ): Promise<{ messages: PathMessage[]; problems: number }>
  /** The user's whole list, newest first. */
  listEntries(userId: string, now: Date): Promise<MemoryRow[]>
  now(): Date
}

export function defaultMemoryReviewDeps(
  db: JobContext['db'],
): MemoryReviewDeps {
  const system = createSystemData(db).memoryReviews
  return {
    findToReview: input => system.findToReview(input),
    previousCoveredUntil: input => system.previousCoveredUntil(input),
    messageIdsAfter: input => system.messageIdsAfter(input),
    recordFailure: input => system.recordFailure(input),
    apply: input => system.apply(input),
    readPath: async (userId, conversationId) => {
      const read = await createUserData(db, { id: userId }).messages.readPath(
        conversationId,
      )
      return {
        messages: read.messages,
        problems: read.problems.length,
      }
    },
    listEntries: (userId, now) =>
      createUserData(db, { id: userId }).memory.list(now),
    now: () => new Date(),
  }
}

const errorName = (error: unknown) =>
  error instanceof Error ? error.name : 'unknown'

export type ReviewOutcome = {
  reviewed: number
  changed: number
  failed: number
}

/**
 * The automatic memory step, run after the summarising loop: for each summary
 * with no finished review, a cheap model proposes changes from the user's own
 * words and a stronger one approves, edits or rejects each; approved changes
 * are applied under the user's memory lock. Off while `MODEL_MEMORY_REVIEW` is
 * unset. A failure is counted and retried, three times at most per quiet
 * period; events carry ids and counts only.
 */
export async function reviewMemories(
  ctx: JobContext,
  deps: MemoryReviewDeps,
): Promise<ReviewOutcome> {
  const { run, model, signal, settings } = ctx
  const stopped = () => signal.aborted
  const outcome: ReviewOutcome = { reviewed: 0, changed: 0, failed: 0 }
  const reviewer = settings.MODEL_MEMORY_REVIEW
  if (reviewer === undefined) {
    await run.event(
      'info',
      'memory',
      'memory review is off: MODEL_MEMORY_REVIEW is not set',
    )
    return outcome
  }
  const now = deps.now()
  const pending = await deps.findToReview({
    limit: MEMORY_REVIEW_BATCH,
    perUserPerDay: settings.MEMORY_REVIEWS_PER_USER_PER_DAY,
    now,
  })

  const portFor =
    (userId: string, modelId: string | undefined): MemoryPort =>
    async ({ system, prompt, abortSignal }) => {
      const answer = await model.generate({
        purpose: 'memory',
        scope: { userId },
        ...(modelId !== undefined && { model: modelId }),
        instructions: system,
        prompt,
        maxOutputTokens: MEMORY_MAX_OUTPUT_TOKENS,
        ...(abortSignal && { abortSignal }),
      })
      return answer.text
    }

  for (const item of pending) {
    if (signal.aborted) break
    const { conversationId, userId, coveredUntil } = item
    try {
      const read = await deps.readPath(userId, conversationId)
      if (read.problems > 0)
        throw new Error('the stored messages are unreadable')
      const previous = await deps.previousCoveredUntil({
        conversationId,
        before: coveredUntil,
      })
      const fresh =
        previous === undefined
          ? undefined
          : await deps.messageIdsAfter({
              conversationId,
              userId,
              after: previous,
            })
      const texts = userTextOf(read.messages, fresh)
      const finish = async (changes: readonly ReviewChange[]) => {
        const applied = await deps.apply({
          userId,
          conversationId,
          coveredUntil,
          limit: settings.MEMORY_MAX_ENTRIES,
          changes,
        })
        outcome.reviewed += 1
        outcome.changed += applied.changes.length
        await run.event('info', 'memory', 'conversation reviewed', {
          conversationId,
          changes: applied.changes.length,
          skippedLimit: applied.skippedLimit,
        })
      }
      if (texts.fresh === '') {
        await finish([])
        continue
      }
      const rows = await deps.listEntries(userId, now)
      const entries: EntryView[] = rows.map((row, index) => ({
        ref: `m${String(index + 1)}`,
        text: row.text,
        league: row.league,
        leagueEnded: row.leagueEnded,
      }))
      run.protect(texts.fresh)
      if (texts.earlier !== '') run.protect(texts.earlier)
      for (const entry of entries) run.protect(entry.text)

      const stop = AbortSignal.any([
        signal,
        AbortSignal.timeout(REVIEW_TIMEOUT_MS),
      ])
      const proposals = await proposeMemories({
        entries,
        texts,
        max: settings.MEMORY_MAX_PROPOSALS,
        port: portFor(userId, undefined),
        signal: stop,
      })
      const approved = await reviewProposals({
        entries,
        texts,
        proposals,
        port: portFor(userId, reviewer),
        signal: stop,
      })
      const idOf = (ref: string) => rows[Number(ref.slice(1)) - 1]?.id
      const changes: ReviewChange[] = []
      for (const change of approved) {
        if (change.action === 'add') {
          changes.push({
            action: 'add',
            text: change.text,
            league: change.league,
          })
          continue
        }
        const id = idOf(change.target)
        if (id === undefined) continue
        changes.push(
          change.action === 'update'
            ? { action: 'update', id, text: change.text }
            : { action: 'remove', id },
        )
      }
      await finish(changes)
    } catch (error) {
      if (stopped()) break
      if (errorName(error) === 'ModelUnavailableError') {
        await run.event('info', 'memory', 'no model key: no memory review', {
          candidates: pending.length,
        })
        break
      }
      outcome.failed += 1
      await deps.recordFailure(item).catch(() => undefined)
      await run.event('warn', 'memory', 'memory review failed', {
        conversationId,
        errorName: errorName(error),
      })
    }
  }
  return outcome
}
