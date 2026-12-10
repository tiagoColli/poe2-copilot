import type { Logger } from '@poe2/core'
import { originsSchema, type MessageStatus } from '@poe2/shapes'
import type { UIMessage } from 'ai'
import type { ChatData } from './chat-data.ts'
import type { TurnResult } from './run-turn.ts'
import { normalizeParts } from './turn-status.ts'

type Part = UIMessage['parts'][number]

export const INTERNAL_ERROR_MESSAGE = 'Something went wrong. Try again.'

type ToolPart = {
  type: string
  toolCallId: string
  toolName?: string
  state: string
  input?: unknown
  output?: unknown
  errorText?: string
}

function completedTools(parts: readonly Part[]): ToolPart[] {
  return parts.filter(
    (part): part is Part & ToolPart =>
      (part.type.startsWith('tool-') || part.type === 'dynamic-tool') &&
      'state' in part &&
      (part.state === 'output-available' || part.state === 'output-error'),
  )
}

function originsOf(output: unknown) {
  if (typeof output !== 'object' || output === null) return undefined
  const parsed = originsSchema.safeParse(
    (output as { origins?: unknown }).origins,
  )
  return parsed.success ? parsed.data : undefined
}

export type TurnPersistence = {
  /** Saves what a finished step produced; never throws, and saves in order. */
  onStepEnd(event: { responseMessage: { parts: Part[] } }): void
  /** The final write: parts and status in one update. Resolves false when it could not be saved. */
  finish(result: TurnResult, status: MessageStatus): Promise<boolean>
}

/**
 * Writes one answer as it grows: after each step with status `streaming`,
 * then once at the end. A write that fails is tried once more and logged; it
 * never reaches the turn, so the turn still ends and frees its slot.
 */
export function createTurnPersistence({
  data,
  conversationId,
  messageId,
  logger,
}: {
  data: Pick<ChatData, 'messages' | 'toolCalls'>
  conversationId: string
  messageId: string
  logger: Logger
}): TurnPersistence {
  let queue: Promise<unknown> = Promise.resolve()
  const recorded = new Set<string>()

  async function attempt(write: () => Promise<unknown>): Promise<boolean> {
    for (let tries = 1; tries <= 2; tries += 1) {
      try {
        await write()
        return true
      } catch (err) {
        if (tries === 2) {
          logger.error({ err, conversationId, messageId }, 'turn write failed')
        }
      }
    }
    return false
  }

  async function recordTools(parts: readonly Part[]): Promise<void> {
    for (const part of completedTools(parts)) {
      const key = `${part.toolCallId}:${part.state}`
      if (recorded.has(key)) continue
      recorded.add(key)
      const failed = part.state === 'output-error'
      const origins = failed ? undefined : originsOf(part.output)
      await data.toolCalls.record({
        conversationId,
        messageId,
        toolCallId: part.toolCallId,
        name: part.toolName ?? part.type.replace(/^tool-/, ''),
        arguments: part.input ?? {},
        result: failed ? { error: part.errorText ?? 'failed' } : part.output,
        status: failed ? 'error' : 'ok',
        ...(origins && { origins }),
      })
    }
  }

  function enqueue(write: () => Promise<boolean>): Promise<boolean> {
    const next = queue.then(write)
    queue = next
    return next
  }

  return {
    onStepEnd({ responseMessage }) {
      const parts = normalizeParts(responseMessage.parts)
      void enqueue(() =>
        attempt(async () => {
          await data.messages.update(messageId, { parts, status: 'streaming' })
          await recordTools(parts)
        }),
      )
    },

    finish(result, status) {
      const parts = normalizeParts(result.parts)
      if (status === 'error') {
        parts.push({
          type: 'data-turn-error',
          data: {
            code: result.code ?? result.reason ?? 'internal',
            message: result.message ?? INTERNAL_ERROR_MESSAGE,
          },
        })
      }
      return enqueue(() =>
        attempt(async () => {
          const written = await data.messages.update(messageId, {
            parts,
            status,
          })
          if (written === undefined) {
            throw new Error('the answer to save is gone')
          }
          await recordTools(parts)
        }),
      )
    },
  }
}
