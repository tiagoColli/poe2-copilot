import type { Logger } from '@poe2/core'
import type { Conversation, StoredMessage, WriteResult } from '@poe2/db/chat'
import type { MessageStatus } from '@poe2/shapes'
import { ApiError } from './api.ts'
import type { ChatData } from './chat-data.ts'
import { noTurns, type TurnControl } from './turn-control.ts'

/** The longest message text a route accepts. */
export const MAX_MESSAGE_CHARS = 50_000
/** The most conversations a list answers, newest activity first. */
export const LIST_LIMIT = 200
/** A user holds at most this many conversations; one more is refused until some are deleted. */
export const MAX_CONVERSATIONS = LIST_LIMIT

/** The part of the user's data layer the service reads and writes. */
export type ConversationData = Pick<ChatData, 'conversations' | 'messages'>

export type UserPartsResult =
  { ok: true; parts: readonly unknown[] } | { ok: false; error: string }

export type ConversationServiceOptions = {
  /** The signed-in user's data layer: it holds the user, so no method takes one. */
  data: ConversationData
  logger: Logger
  turns?: TurnControl
  /**
   * Runs a task after the same user's earlier ones. The message limit check and
   * the message write run inside it, so parallel sends cannot all pass the check.
   */
  serialise?: <T>(task: () => Promise<T>) => Promise<T>
  /** Runs before a new user message is stored (the rate limit); throws `ApiError` to refuse. */
  beforeUserMessage?: () => Promise<void>
  /** Turns the sent text into the message's parts; the default is one text part. */
  buildUserParts?: (input: {
    conversationId: string
    text: string
  }) => Promise<UserPartsResult>
}

export type PathMessage = Omit<StoredMessage, 'status'> & {
  status: MessageStatus
}

export type ConversationRead = {
  conversation: Conversation
  path: PathMessage[]
  problems: { messageId: string; reason: string }[]
  archived: boolean
  summary: string | null
}

export type ConversationService = ReturnType<typeof createConversationService>

const notFound = () => new ApiError(404, 'not_found')

const textParts = ({ text }: { text: string }): Promise<UserPartsResult> =>
  Promise.resolve({ ok: true, parts: [{ type: 'text', text }] })

/**
 * A `streaming` message nobody is writing is shown as `interrupted`, so a
 * lost turn never keeps the page waiting. Nothing is written.
 */
function shownStatus(status: MessageStatus, running: boolean): MessageStatus {
  return status === 'streaming' && !running ? 'interrupted' : status
}

/**
 * The rules around a conversation, apart from the streamed turn. It sees only
 * the data layer of the signed-in user, so another user's rows are simply
 * not there and read as `not_found`. Every method checks, in this order:
 * ownership (404), archived (409), turn running (409), the rate guard (429).
 */
export function createConversationService({
  data,
  logger,
  turns = noTurns,
  serialise = task => task(),
  beforeUserMessage,
  buildUserParts = textParts,
}: ConversationServiceOptions) {
  async function read(id: string): Promise<ConversationRead> {
    const view = await data.conversations.view(id)
    if (view === undefined) throw notFound()
    if (view.problems.length > 0) {
      logger.warn(
        { conversationId: id, problems: view.problems.length },
        'stored messages that could not be read were left out',
      )
    }
    const running = turns.isRunning(id)
    return {
      conversation: view.conversation,
      path: view.path.map(message => ({
        ...message,
        status: shownStatus(message.status, running),
      })),
      problems: view.problems,
      archived: view.archived,
      summary: view.summary,
    }
  }

  async function writable(
    id: string,
    { whileRunning }: { whileRunning: boolean },
  ): Promise<Conversation> {
    const view = await data.conversations.view(id)
    if (view === undefined) throw notFound()
    if (view.archived) throw new ApiError(409, 'archived')
    if (!whileRunning && turns.isRunning(id)) {
      throw new ApiError(409, 'turn_running')
    }
    return view.conversation
  }

  async function newUserParts(conversationId: string, text: string) {
    const built = await buildUserParts({ conversationId, text })
    if (!built.ok) throw new ApiError(400, built.error)
    return built.parts
  }

  async function target(
    conversationId: string,
    messageId: string,
    role: 'user' | 'assistant',
  ): Promise<StoredMessage> {
    const message = await data.messages.get(messageId)
    if (message?.conversationId !== conversationId) throw notFound()
    if (message.role !== role) throw new ApiError(400, 'wrong_message_role')
    return message
  }

  return {
    create(input: { title?: string } = {}): Promise<Conversation> {
      return serialise(async () => {
        const held = await data.conversations.list({ limit: MAX_CONVERSATIONS })
        if (held.length >= MAX_CONVERSATIONS) {
          throw new ApiError(409, 'too_many_conversations')
        }
        return data.conversations.create(input)
      })
    },

    list(): Promise<Conversation[]> {
      return data.conversations.list({ limit: LIST_LIMIT })
    },

    read,

    async rename(id: string, title: string): Promise<Conversation> {
      await writable(id, { whileRunning: true })
      const row = await data.conversations.rename(id, title)
      if (row === undefined) throw notFound()
      return row
    },

    /** Stops a running turn first and waits for its final save, so nothing is written to a deleted conversation. */
    async remove(id: string): Promise<void> {
      if ((await data.conversations.get(id)) === undefined) throw notFound()
      if (turns.isRunning(id)) await turns.stop(id, 'user')
      if (!(await data.conversations.delete(id))) throw notFound()
    },

    /**
     * Stores a user message after the current one. The caller that streams the
     * answer holds the turn slot already, so a running turn is not refused here.
     */
    async appendUserMessage(input: {
      conversationId: string
      clientId: string
      text: string
    }): Promise<WriteResult> {
      const { conversationId, clientId, text } = input
      const conversation = await writable(conversationId, {
        whileRunning: true,
      })
      const repeat = await data.messages.getByClientId(conversationId, clientId)
      if (repeat !== undefined) return { message: repeat, created: false }
      return serialise(async () => {
        await beforeUserMessage?.()
        const parts = await newUserParts(conversationId, text)
        const written = await data.messages.append({
          conversationId,
          ...(conversation.currentMessageId !== null && {
            parentId: conversation.currentMessageId,
          }),
          role: 'user',
          parts,
          clientId,
        })
        if (written === undefined) throw notFound()
        return written
      })
    },

    /** A new version of a user message, next to the old one; the current path moves to it. */
    async edit(input: {
      conversationId: string
      messageId: string
      clientId: string
      text: string
    }): Promise<ConversationRead> {
      const { conversationId, messageId, clientId, text } = input
      await writable(conversationId, { whileRunning: false })
      await target(conversationId, messageId, 'user')
      const repeat = await data.messages.getByClientId(conversationId, clientId)
      if (repeat === undefined) {
        await serialise(async () => {
          await beforeUserMessage?.()
          const parts = await newUserParts(conversationId, text)
          const written = await data.messages.addSibling({
            siblingOf: messageId,
            role: 'user',
            parts,
            clientId,
          })
          if (written === undefined) throw notFound()
        })
      }
      return read(conversationId)
    },

    /** A new, empty answer next to the old one; the next turn fills it. */
    async regenerate(input: {
      conversationId: string
      messageId: string
    }): Promise<ConversationRead> {
      const { conversationId, messageId } = input
      await writable(conversationId, { whileRunning: false })
      await target(conversationId, messageId, 'assistant')
      const written = await data.messages.addSibling({
        siblingOf: messageId,
        role: 'assistant',
        parts: [],
        status: 'interrupted',
      })
      if (written === undefined) throw notFound()
      return read(conversationId)
    },
  }
}
