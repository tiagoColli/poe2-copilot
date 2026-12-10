import { leagueDay, type Logger } from '@poe2/core'
import {
  sessionContextSchema,
  sessionNote,
  buildSessionContext,
  type SessionContextValue,
} from './session-context.ts'
import { gatherSessionInputs, type SessionPorts } from './session-inputs.ts'

export type EnsureSessionContextInput = {
  conversationId: string
  /** The stored path up to the new user message. */
  path: readonly { role: string; status?: string | undefined }[]
  chars: number
  ports: SessionPorts & {
    conversations: {
      get: (id: string) => Promise<{ sessionContext: unknown } | undefined>
      setSessionContext: (
        id: string,
        value: unknown,
        memoryTexts?: readonly string[],
      ) => Promise<boolean>
    }
  }
  logger: Logger
}

function readStored(
  stored: unknown,
  conversationId: string,
  logger: Logger,
): SessionContextValue | undefined {
  const parsed = sessionContextSchema.safeParse(stored)
  if (parsed.success) return parsed.data
  logger.error({ conversationId }, 'stored session context is malformed')
  return undefined
}

/**
 * The conversation's background block: the stored one, or one built now and
 * stored while no answer has completed yet. Never throws; a turn without a
 * block is better than no turn. Undefined means the turn goes without one.
 */
export async function ensureSessionContext({
  conversationId,
  path,
  chars,
  ports,
  logger,
}: EnsureSessionContextInput): Promise<SessionContextValue | undefined> {
  try {
    const row = await ports.conversations.get(conversationId)
    if (row === undefined) return undefined
    if (row.sessionContext !== null && row.sessionContext !== undefined) {
      return readStored(row.sessionContext, conversationId, logger)
    }
    if (path.some(m => m.role === 'assistant' && m.status === 'complete')) {
      logger.info({ conversationId }, 'conversation has no session context')
      return undefined
    }
    const { inputs, reviewIds } = await gatherSessionInputs(
      ports,
      conversationId,
    )
    const value = buildSessionContext(inputs, chars)
    const stored = await ports.conversations.setSessionContext(
      conversationId,
      value,
      inputs.memories.map(memory => memory.text),
    )
    if (!stored) {
      const again = await ports.conversations.get(conversationId)
      return readStored(again?.sessionContext, conversationId, logger)
    }
    if (reviewIds.length > 0) {
      try {
        await ports.reviews.markTold(reviewIds)
      } catch (err) {
        logger.error({ err, conversationId }, 'could not mark changes told')
      }
    }
    return value
  } catch (err) {
    logger.error({ err, conversationId }, 'could not build session context')
    return undefined
  }
}

/** The note for the newest user message when the league has moved on since the block was built. A failing lookup gives none. */
export async function currentLeagueNote(
  block: SessionContextValue,
  ports: Pick<SessionPorts, 'now' | 'currentLeague'>,
  logger: Logger,
): Promise<string | undefined> {
  try {
    const now = ports.now()
    const league = await ports.currentLeague(now)
    return sessionNote(
      block.league,
      league === undefined
        ? null
        : { name: league.name, day: leagueDay(league.startsAt, now) },
    )
  } catch (err) {
    logger.warn({ err }, 'could not read the current league for the day note')
    return undefined
  }
}
