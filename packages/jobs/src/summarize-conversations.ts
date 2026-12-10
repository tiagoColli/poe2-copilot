import { createSystemData, type DueConversation } from '@poe2/db/system'
import { createUserData } from '@poe2/db/chat'
import {
  renderTranscript,
  summarize,
  summaryMessages,
  type StoredCompaction,
  type SummaryMessage,
} from '@poe2/model/summary'
import { z } from 'zod'
import { defineJob, FinalJobError, type JobContext } from './define.ts'
import {
  defaultMemoryReviewDeps,
  reviewMemories,
} from './memory/review-memories.ts'

/** The run stops starting conversations after this long, so the last one ends before the job's expiry. */
export const RUN_DEADLINE_MS = 600_000
/** Both summary attempts of one conversation together. */
export const CONVERSATION_TIMEOUT_MS = 60_000
/** Failures for the same newest message after which a conversation is left alone. */
export const MAX_FAILURES = 3

const SUMMARY_MAX_OUTPUT_TOKENS = 800

type Attempts = Map<string, { newestAt: string; count: number }>

export type SummaryJobDeps = {
  findDue(input: {
    quietBefore: Date
    limit: number
    /** Conversations to leave out, each for the newest message it was given up at. */
    skip: { conversationId: string; newestAt: string }[]
  }): Promise<DueConversation[]>
  save(input: {
    conversationId: string
    userId: string
    summary: string
    coveredUntil: string
  }): Promise<boolean>
  /** The current path of the conversation and its stored compaction, read as its owner. */
  read(
    userId: string,
    conversationId: string,
  ): Promise<{
    messages: (SummaryMessage & { id: string })[]
    problems: number
    compaction: StoredCompaction | undefined
  }>
  now(): number
  /** Failures by conversation, in this process only. */
  attempts: Attempts
  /** The automatic memory step after the summarising loop; its failures are events, never counted as failures of the run. */
  reviewMemories?(ctx: JobContext): Promise<unknown>
  /** A step that runs after a summary is stored; its failures are events, never counted as failures of the run. */
  afterSummary?(
    conversation: { conversationId: string; userId: string },
    ctx: JobContext,
  ): Promise<void>
}

const processAttempts: Attempts = new Map()

export function defaultSummaryDeps(db: JobContext['db']): SummaryJobDeps {
  const system = createSystemData(db)
  return {
    findDue: input => system.summaries.findDue(input),
    save: input => system.summaries.save(input),
    read: async (userId, conversationId) => {
      const data = createUserData(db, { id: userId })
      const read = await data.messages.readPath(conversationId)
      const compaction = await data.conversations.getCompaction(conversationId)
      return {
        messages: read.messages,
        problems: read.problems.length,
        compaction,
      }
    },
    now: () => Date.now(),
    attempts: processAttempts,
    reviewMemories: memoryCtx =>
      reviewMemories(memoryCtx, defaultMemoryReviewDeps(db)),
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown'
}

const hasAssistantText = (messages: readonly SummaryMessage[]) =>
  messages.some(
    m =>
      m.role === 'assistant' &&
      m.parts.some(p => p.type === 'text' && typeof p['text'] === 'string'),
  )

type Outcome = 'saved' | 'skipped' | 'failed'

/** Runs one pass: summarises the due conversations, oldest first, within the batch and the deadline. */
export async function summarizeConversations(
  ctx: JobContext,
  deps: SummaryJobDeps,
): Promise<{
  fetched: number
  saved: number
  skipped: number
  failed: number
}> {
  const { run, logger, model, signal, settings } = ctx
  const started = deps.now()
  const quietBefore = new Date(
    started - settings.CHAT_SUMMARY_QUIET_MINUTES * 60_000,
  )
  /** Conversations given up on for their newest message: they would fill every batch again. */
  const left = new Map<string, string>()
  const skipList = () => {
    const skip = new Map(left)
    for (const [conversationId, known] of deps.attempts) {
      if (known.count >= MAX_FAILURES) skip.set(conversationId, known.newestAt)
    }
    return [...skip].map(([conversationId, newestAt]) => ({
      conversationId,
      newestAt,
    }))
  }
  const due: DueConversation[] = []
  let saved = 0
  let skipped = 0
  let failed = 0
  let attempted = 0
  const isStopped = () => signal.aborted

  async function one(conversation: DueConversation): Promise<Outcome> {
    const { conversationId, userId, newestAt } = conversation
    const known = deps.attempts.get(conversationId)
    if (known?.newestAt === newestAt && known.count >= MAX_FAILURES) {
      return 'skipped'
    }
    const fail = (): void => {
      const count = known?.newestAt === newestAt ? known.count + 1 : 1
      deps.attempts.set(conversationId, { newestAt, count })
    }
    const read = await deps.read(userId, conversationId)
    if (read.problems > 0 || !hasAssistantText(read.messages)) {
      left.set(conversationId, newestAt)
      await run.event('warn', 'summary', 'conversation skipped', {
        conversationId,
        reason: read.problems > 0 ? 'unreadable' : 'no-answer-text',
      })
      return 'skipped'
    }
    const { summary: previous, messages } = summaryMessages(
      read.messages,
      read.compaction,
    )
    run.protect(renderTranscript(messages, { previousSummary: previous }).text)
    const result = await summarize({
      kind: 'conversation',
      messages,
      previousSummary: previous,
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(CONVERSATION_TIMEOUT_MS),
      ]),
      port: async ({ system, prompt, abortSignal }) => {
        const answer = await model.generate({
          purpose: 'summary',
          scope: { userId, conversationId },
          instructions: system,
          prompt,
          maxOutputTokens: SUMMARY_MAX_OUTPUT_TOKENS,
          ...(abortSignal && { abortSignal }),
        })
        return { text: answer.text, finishReason: answer.finishReason }
      },
    }).catch((error: unknown) => {
      if (errorName(error) !== 'ModelUnavailableError' && !isStopped()) {
        fail()
      }
      throw error
    })
    if (!result.ok) {
      fail()
      left.set(conversationId, newestAt)
      await run.event('warn', 'summary', 'summary refused by the check', {
        conversationId,
        issues: result.issues,
      })
      return 'skipped'
    }
    const stored = await deps.save({
      conversationId,
      userId,
      summary: result.text,
      coveredUntil: newestAt,
    })
    deps.attempts.delete(conversationId)
    if (!stored) {
      left.set(conversationId, newestAt)
      return 'skipped'
    }
    await run.event('info', 'summary', 'conversation summarised', {
      conversationId,
    })
    if (deps.afterSummary !== undefined) {
      await deps
        .afterSummary({ conversationId, userId }, ctx)
        .catch((error: unknown) =>
          run.event('warn', 'memory', 'memory step failed', {
            conversationId,
            errorName: errorName(error),
          }),
        )
    }
    return 'saved'
  }

  let budget = settings.CHAT_SUMMARY_BATCH
  const seen = new Set<string>()
  let ended = false
  while (budget > 0 && !ended && !isStopped()) {
    const requested = budget
    const batch = await deps.findDue({
      quietBefore,
      limit: requested,
      skip: skipList(),
    })
    const fresh = batch.filter(c => !seen.has(c.conversationId))
    if (fresh.length === 0) break
    due.push(...fresh)
    let skippedHere = 0
    for (const conversation of fresh) {
      seen.add(conversation.conversationId)
      if (isStopped()) {
        ended = true
        break
      }
      if (deps.now() - started >= RUN_DEADLINE_MS) {
        await run.event('info', 'summary', 'run deadline reached', {
          remaining: due.length - attempted,
        })
        ended = true
        break
      }
      attempted += 1
      try {
        const outcome = await one(conversation)
        if (outcome === 'saved') saved += 1
        else {
          skipped += 1
          skippedHere += 1
        }
      } catch (error) {
        if (isStopped()) {
          ended = true
          break
        }
        if (errorName(error) === 'ModelUnavailableError') {
          await run.event(
            'info',
            'summary',
            'no model key: nothing summarised',
            { candidates: due.length },
          )
          skipped += due.length - saved - skipped - failed
          ended = true
          break
        }
        failed += 1
        await run.event('warn', 'summary', 'conversation failed', {
          conversationId: conversation.conversationId,
          errorName: errorName(error),
        })
      }
    }
    budget -= fresh.length - skippedHere
    if (batch.length < requested) break
  }

  if (deps.reviewMemories !== undefined && !isStopped()) {
    await deps.reviewMemories(ctx).catch((error: unknown) =>
      run.event('warn', 'memory', 'memory step failed', {
        errorName: errorName(error),
      }),
    )
  }

  run.count({ fetched: due.length, upserted: saved, skipped })
  logger.info(
    { fetched: due.length, saved, skipped, failed },
    'conversation summaries',
  )
  if (attempted > 0 && failed === attempted && saved === 0) {
    throw new FinalJobError('every conversation failed to summarise')
  }
  return { fetched: due.length, saved, skipped, failed }
}

export const summarizeConversationsJob = defineJob({
  name: 'summarize-conversations',
  description:
    'Writes a short summary of each conversation that has gone quiet and has none covering its last message.',
  data: z.object({}),
  cron: '0 * * * *',
  handler: (_data, ctx) =>
    summarizeConversations(ctx, defaultSummaryDeps(ctx.db)),
})
