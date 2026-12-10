import type { ChatSettings, Logger } from '@poe2/core'
import { loadedSkills } from '@poe2/core'
import {
  boundaryOnPath,
  type StoredCompaction,
  type SummarizeResult,
  type SummaryMessage,
} from '@poe2/model'
import type { ModelMessage, ToolSet, UIMessage } from 'ai'
import type { ChatData } from '../chat-data.ts'
import {
  planCompaction,
  shouldCompact,
  type CompactionReason,
} from './compaction.ts'
import { prepareHistory } from './prepare-history.ts'
import { STUB_STEP } from './stub.ts'

/** One budget for the whole summary, both attempts together. */
export const CHAT_COMPACT_TIMEOUT_MS = 20_000

const RETRY_AFTER_TURNS = 5
const RETRY_AFTER_MS = 10 * 60_000

/** Asks the model for a compaction summary of the folded messages. */
export type Summarizer = (input: {
  messages: SummaryMessage[]
  previousSummary: string | undefined
  loadedSkills: string[]
  signal: AbortSignal
}) => Promise<SummarizeResult>

/**
 * Remembers, per conversation and in this process only, a summary that failed:
 * no new attempt until 5 more user turns or 10 minutes have passed, so a
 * conversation that cannot be summarised does not pay for it every turn.
 */
export function createCompactionAttempts({
  now = Date.now,
}: { now?: () => number } = {}) {
  const failures = new Map<string, { userTurns: number; at: number }>()
  return {
    failed(conversationId: string, userTurns: number): void {
      const at = now()
      for (const [id, failure] of failures) {
        if (at - failure.at >= RETRY_AFTER_MS) failures.delete(id)
      }
      failures.set(conversationId, { userTurns, at })
    },
    blocked(conversationId: string, userTurns: number): boolean {
      const failure = failures.get(conversationId)
      if (failure === undefined) return false
      return (
        userTurns - failure.userTurns < RETRY_AFTER_TURNS &&
        now() - failure.at < RETRY_AFTER_MS
      )
    },
  }
}

export type CompactionAttempts = ReturnType<typeof createCompactionAttempts>

export type PrepareTurnInput = {
  conversationId: string
  /** The stored path up to and including the new user message. */
  path: readonly UIMessage[]
  tools?: ToolSet
  settings: ChatSettings
  data: {
    conversations: Pick<
      ChatData['conversations'],
      'getCompaction' | 'saveCompaction'
    >
    modelCalls: Pick<ChatData['modelCalls'], 'lastChatPromptTokens'>
  }
  summarize: Summarizer
  attempts: CompactionAttempts
  logger: Logger
  /** The turn's stop signal: a stop or a shutdown ends the summary and the turn goes on without it. */
  signal: AbortSignal
  timeoutMs?: number
}

export type PreparedTurn = {
  history: ModelMessage[]
  /** Set when this call stored a new summary. */
  reason?: CompactionReason
}

function never(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason as Error)
    signal.addEventListener('abort', () => {
      reject(signal.reason as Error)
    })
  })
}

/**
 * Builds the model's history for a turn. Before the turn starts, and only
 * then, an over-long conversation gets its older messages folded into a
 * summary that is stored and reused. A failed, slow or stopped summary costs
 * nothing but the folding: the turn goes on with the stored summary (if any)
 * and the stubbed rest.
 */
export async function prepareTurn(
  input: PrepareTurnInput,
): Promise<PreparedTurn> {
  const { conversationId, path, settings, data, logger, signal } = input
  const keep = {
    keepTurns: settings.CHAT_KEEP_TURNS,
    step: STUB_STEP,
    ...(input.tools && { tools: input.tools }),
  }
  const stored = await data.conversations.getCompaction(conversationId)
  const at = boundaryOnPath(path, stored?.boundaryId)
  const valid =
    stored !== undefined && at !== undefined && stored.summary !== null
  const current: Pick<StoredCompaction, 'summary' | 'boundaryId'> | undefined =
    valid ? stored : undefined
  const fallback = async (): Promise<PreparedTurn> => ({
    history: await prepareHistory({ path, compaction: current, ...keep }),
  })

  const unfolded = path.slice(valid ? at + 1 : 0)
  const userTurns = unfolded.filter(m => m.role === 'user').length
  const promptTokens = await data.modelCalls.lastChatPromptTokens(
    conversationId,
    {
      pathMessageIds: path.map(m => m.id),
      after: valid ? stored.compactedAt : null,
    },
  )
  const reason = shouldCompact(
    { promptTokens, userTurns },
    {
      tokens: settings.CHAT_COMPACT_TOKENS,
      turns: settings.CHAT_COMPACT_TURNS,
    },
  )
  if (reason === undefined) return fallback()

  const plan = planCompaction({
    path,
    boundaryId: valid ? (stored.boundaryId ?? undefined) : undefined,
    settings: {
      keepTurns: settings.CHAT_KEEP_TURNS,
      minFold: settings.CHAT_COMPACT_MIN_FOLD,
    },
    promptTokens,
  })
  if (plan === undefined) return fallback()
  if (input.attempts.blocked(conversationId, userTurns)) return fallback()

  const budget = AbortSignal.any([
    signal,
    AbortSignal.timeout(input.timeoutMs ?? CHAT_COMPACT_TIMEOUT_MS),
  ])
  try {
    const result = await Promise.race([
      input.summarize({
        messages: plan.messages,
        previousSummary: current?.summary ?? undefined,
        loadedSkills: loadedSkills(plan.messages.flatMap(m => m.parts)),
        signal: budget,
      }),
      never(budget),
    ])
    if (!result.ok) {
      input.attempts.failed(conversationId, userTurns)
      logger.warn(
        { conversationId, issues: result.issues },
        'compaction summary refused',
      )
      return await fallback()
    }
    const saved = await data.conversations.saveCompaction(conversationId, {
      summary: result.text,
      boundaryMessageId: plan.boundaryId,
    })
    if (!saved) {
      logger.warn({ conversationId }, 'compaction summary not stored')
      return await fallback()
    }
    return {
      history: await prepareHistory({
        path,
        compaction: { summary: result.text, boundaryId: plan.boundaryId },
        ...keep,
      }),
      reason,
    }
  } catch (err) {
    if (!signal.aborted) {
      input.attempts.failed(conversationId, userTurns)
      logger.warn(
        { conversationId, error: err instanceof Error ? err.name : 'unknown' },
        'compaction failed',
      )
    }
    return fallback()
  }
}
