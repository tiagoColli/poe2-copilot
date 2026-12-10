import type { ChatSettings, Logger } from '@poe2/core'
import { summarize, type ModelClient } from '@poe2/model'
import type { StoredMessage } from '@poe2/db/chat'
import type { Registry } from '@poe2/tools'
import type { ModelMessage, UIMessage, UIMessageChunk } from 'ai'
import type { ToolRuntime } from '../run-tool.ts'
import { ApiError, type ApiUser } from './api.ts'
import type { ChatData } from './chat-data.ts'
import {
  MAX_MESSAGE_CHARS,
  type ConversationService,
} from './conversation-service.ts'
import {
  prepareTurn,
  type CompactionAttempts,
  type Summarizer,
} from './context/prepare-turn.ts'
import {
  currentLeagueNote,
  ensureSessionContext,
  type EnsureSessionContextInput,
} from './context/ensure-session-context.ts'
import { withSessionNote } from './context/session-context.ts'
import type { ChatLimits } from './limits.ts'
import type { ModelCallHooks } from './model-guard.ts'
import { runTurn } from './run-turn.ts'
import { titleConversation } from './title.ts'
import { createTurnPersistence } from './turn-persistence.ts'
import type { TurnRegistry } from './turn-registry.ts'
import { finalStatus } from './turn-status.ts'
import { withFinalError } from './turn-stream.ts'

export { MAX_MESSAGE_CHARS }

/** Sent with the 503 of a turn refused during shutdown. */
export const SHUTDOWN_RETRY_SECONDS = 5

export type ChatTurnDeps = {
  logger: Logger
  registry: TurnRegistry
  model: Pick<ModelClient, 'bind'>
  toolbox: { registry: Registry; runtime: ToolRuntime }
  limits: ChatLimits
  /** The system prompt: fixed text plus the index of specialists. */
  instructions: string
  /** The conversation service over one request's data layer (it holds the rate guard and the paste intake). */
  serviceFor: (data: ChatData, user: ApiUser) => ConversationService
  /** The spend guard and the like, per request. */
  hooks?: (request: { user: ApiUser; data: ChatData }) => ModelCallHooks
  /** When a long conversation is folded into a summary, and what remembers a summary that failed. */
  compaction: { settings: ChatSettings; attempts: CompactionAttempts }
  /** The background block of a new conversation; absent, requests carry none. */
  sessionContext?: {
    chars: number
    portsFor: (request: {
      user: ApiUser
      data: ChatData
    }) => EnsureSessionContextInput['ports']
  }
  /** Replaces how the model's history is built (tests); the default is `prepareTurn`. */
  history?: (path: readonly StoredMessage[]) => Promise<ModelMessage[]>
}

export type ChatTurnRequest = {
  user: ApiUser
  data: ChatData
  conversationId: string
  /** Absent: answer the tail of the conversation (after an edit or regenerate). */
  message?: { clientId: string; text: string }
}

export type StartedTurn = {
  /** The UI message stream; the response is one reader of it. */
  events: ReadableStream<UIMessageChunk>
  /** Resolves after the final save and the title, with the slot freed. Never rejects. */
  finished: Promise<void>
}

const CACHE_MARK = { openrouter: { cacheControl: { type: 'ephemeral' } } }

export function uiMessage(message: StoredMessage): UIMessage {
  return { id: message.id, role: message.role, parts: message.parts }
}

function textOf(parts: readonly UIMessage['parts'][number][]): string {
  return parts
    .flatMap(part => (part.type === 'text' ? [part.text] : []))
    .join('')
}

/** Marks the system prompt and the last stored message for the provider's prompt cache. */
function withCacheMarks(
  instructions: string,
  history: ModelMessage[],
): {
  instructions: {
    role: 'system'
    content: string
    providerOptions: typeof CACHE_MARK
  }
  history: ModelMessage[]
} {
  const last = history.at(-1)
  return {
    instructions: {
      role: 'system',
      content: instructions,
      providerOptions: CACHE_MARK,
    },
    history:
      last === undefined
        ? history
        : [
            ...history.slice(0, -1),
            {
              ...last,
              providerOptions: { ...last.providerOptions, ...CACHE_MARK },
            },
          ],
  }
}

/** The summary call: recorded for the user and conversation, not for a message (the answer does not exist yet). */
function compactionSummarizer(
  deps: ChatTurnDeps,
  { user, data, conversationId }: ChatTurnRequest,
): Summarizer {
  const bound = deps.model.bind({
    record: data.modelCalls.recorder,
    scope: { userId: user.id, conversationId },
  })
  return ({ messages, previousSummary, loadedSkills, signal }) =>
    summarize({
      kind: 'compaction',
      messages,
      previousSummary,
      loadedSkills,
      signal,
      port: async ({ system, prompt, abortSignal }) => {
        const result = await bound.generate({
          purpose: 'summary',
          instructions: system,
          prompt,
          maxOutputTokens: 700,
          ...(abortSignal && { abortSignal }),
        })
        return { text: result.text, finishReason: result.finishReason }
      },
    })
}

async function buildHistory(
  deps: ChatTurnDeps,
  request: ChatTurnRequest,
  path: readonly StoredMessage[],
  signal: AbortSignal,
): Promise<ModelMessage[]> {
  const { history, reason } = await prepareTurn({
    conversationId: request.conversationId,
    path: path.map(uiMessage),
    settings: deps.compaction.settings,
    data: request.data,
    summarize: compactionSummarizer(deps, request),
    attempts: deps.compaction.attempts,
    logger: deps.logger,
    signal,
  })
  if (reason !== undefined) {
    deps.logger.info(
      { conversationId: request.conversationId, reason },
      'conversation compacted',
    )
  }
  return history
}

/** The background block first, and the day note on the newest user message. */
async function withBackground(
  deps: ChatTurnDeps,
  request: ChatTurnRequest,
  path: readonly StoredMessage[],
  history: ModelMessage[],
): Promise<ModelMessage[]> {
  if (deps.sessionContext === undefined) return history
  const ports = deps.sessionContext.portsFor(request)
  const block = await ensureSessionContext({
    conversationId: request.conversationId,
    path,
    chars: deps.sessionContext.chars,
    ports,
    logger: deps.logger,
  })
  if (block === undefined) return history
  const note = await currentLeagueNote(block, ports, deps.logger)
  return [
    { role: 'user', content: block.text },
    ...withSessionNote(history, note),
  ]
}

type Tail = { user: StoredMessage; shell?: StoredMessage }

async function chooseTail(
  deps: ChatTurnDeps,
  { data, user, conversationId, message }: ChatTurnRequest,
  path: readonly StoredMessage[],
): Promise<Tail> {
  if (message !== undefined) {
    const repeat = await data.messages.getByClientId(
      conversationId,
      message.clientId,
    )
    if (repeat !== undefined) {
      if (await data.messages.hasReply(repeat.id)) {
        throw new ApiError(409, 'duplicate_message')
      }
      return { user: repeat }
    }
    const { message: stored } = await deps
      .serviceFor(data, user)
      .appendUserMessage({ conversationId, ...message })
    return { user: stored }
  }
  const last = path.at(-1)
  if (last?.role === 'user') return { user: last }
  const parent = path.at(-2)
  if (
    last?.role === 'assistant' &&
    last.status === 'interrupted' &&
    last.parts.length === 0 &&
    parent?.role === 'user'
  ) {
    return { user: parent, shell: last }
  }
  throw new ApiError(400, 'nothing_to_answer')
}

/**
 * Starts the answer to a conversation's tail: claims the conversation's slot,
 * stores the user message, builds the model's history from the stored path,
 * adds the assistant message and runs the loop. Everything refused is refused
 * before the stream starts, with the slot freed and nothing half stored. After
 * that the turn runs on its own: closing the connection does not stop it.
 */
export async function startChatTurn(
  deps: ChatTurnDeps,
  request: ChatTurnRequest,
): Promise<StartedTurn> {
  const { logger, registry } = deps
  const { user, data, conversationId } = request
  const view = await data.conversations.view(conversationId)
  if (view === undefined) throw new ApiError(404, 'not_found')
  if (view.archived) throw new ApiError(409, 'archived')

  const claim = registry.claim(conversationId, user.id)
  if (!claim.ok) {
    switch (claim.reason) {
      case 'busy':
        throw new ApiError(409, 'turn_running')
      case 'too_many_turns':
        throw new ApiError(429, 'too_many_turns', { retryAfterSeconds: 10 })
      case 'user_refused':
        throw new ApiError(403, 'forbidden')
      case 'shutting_down':
        throw new ApiError(503, 'shutting_down', {
          retryAfterSeconds: SHUTDOWN_RETRY_SECONDS,
        })
    }
  }
  const turn = claim.turn
  let started = false
  try {
    const tail = await chooseTail(deps, request, view.path)
    const read = await data.messages.readPath(conversationId)
    if (read.problems.length > 0) {
      logger.error(
        { conversationId, problems: read.problems },
        'the stored conversation could not be read in full',
      )
      throw new ApiError(500, 'conversation_damaged')
    }
    const path = read.messages.filter(m => m.id !== tail.shell?.id)
    const toUser = path.slice(0, path.findIndex(m => m.id === tail.user.id) + 1)
    const prepared = deps.history
      ? await deps.history(toUser)
      : await buildHistory(deps, request, toUser, turn.signal)
    const stored = await withBackground(deps, request, toUser, prepared)
    const marked = withCacheMarks(deps.instructions, stored)

    let answerId: string
    if (tail.shell !== undefined) {
      await data.messages.update(tail.shell.id, { status: 'streaming' })
      answerId = tail.shell.id
    } else {
      const added = await data.messages.append({
        conversationId,
        parentId: tail.user.id,
        role: 'assistant',
        parts: [],
        status: 'streaming',
      })
      if (added === undefined) throw new ApiError(404, 'not_found')
      answerId = added.message.id
    }
    turn.setMessageId(answerId)

    const bound = deps.model.bind({
      record: data.modelCalls.recorder,
      scope: { userId: user.id, conversationId, messageId: answerId },
    })
    const persistence = createTurnPersistence({
      data,
      conversationId,
      messageId: answerId,
      logger,
    })
    const { events, done } = runTurn({
      stream: call => bound.stream(call),
      instructions: marked.instructions,
      history: marked.history,
      originalMessages: toUser.map(uiMessage),
      toolbox: { ...deps.toolbox, user, conversationId },
      limits: deps.limits,
      ui: {
        messageId: answerId,
        onStepEnd: event => {
          persistence.onStepEnd(event)
        },
      },
      ...(deps.hooks && { hooks: deps.hooks({ user, data }) }),
      signal: turn.signal,
      logger,
    })

    const needsTitle =
      view.conversation.title === null && !view.conversation.titleSetByUser
    const userText = textOf(tail.user.parts)
    const finished = (async () => {
      try {
        const result = await done
        const status = finalStatus(result, turn.stopReason())
        const saved = await persistence.finish(result, status)
        if (!saved && turn.stopReason() === 'user_deleted') {
          logger.info({ conversationId }, 'turn store gone')
        }
        if (needsTitle && saved) {
          const background = titleConversation({
            data,
            bound,
            conversationId,
            userText,
            answerText: textOf(result.parts),
            logger,
          })
          registry.track(background)
        }
      } catch (err) {
        logger.error({ err, conversationId }, 'turn failed')
      } finally {
        turn.release()
      }
    })()
    started = true
    return { events: withFinalError(events, done), finished }
  } finally {
    if (!started) turn.release()
  }
}
