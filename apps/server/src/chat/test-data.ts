import { randomUUID } from 'node:crypto'
import type { Conversation, StoredMessage, WriteResult } from '@poe2/db/chat'
import type { ModelCallRow } from '@poe2/model'
import type { ChatData } from './chat-data.ts'

type Archive = { summary: string }
type Compaction = {
  summary: string | null
  boundaryId: string | null
  compactedAt: Date | null
}
type SpendRow = { userId: string; cost: number | null; at: Date }
type ToolCallRow = {
  userId: string
  toolCallId: string
  name: string
  status: string | undefined
  result: unknown
  origins: unknown
  messageId: string
}

/**
 * An in-memory stand-in for the user data layer, for tests of the service and
 * the routes that need no database. Each `forUser` view sees only that
 * user's rows, as the real layer does.
 */
export function createFakeStore() {
  const conversations = new Map<string, Conversation>()
  const messages = new Map<string, StoredMessage>()
  const archived = new Map<string, Archive>()
  const compactions = new Map<string, Compaction>()
  const tokenRows: {
    userId: string
    conversationId: string
    messageId: string
    tokens: number | null
    at: Date
  }[] = []
  const toolCalls: ToolCallRow[] = []
  const modelCalls: ModelCallRow[] = []
  const spend: SpendRow[] = []
  const pastedItems: {
    userId: string
    conversationId: string
    originalText: string
  }[] = []
  let tick = 0
  const now = () => new Date(Date.UTC(2026, 0, 1) + (tick += 1000))

  function pathOf(conversation: Conversation): StoredMessage[] {
    const path: StoredMessage[] = []
    let id = conversation.currentMessageId
    while (id !== null) {
      const message = messages.get(id)
      if (message === undefined) break
      path.unshift(message)
      id = message.parentId
    }
    return path
  }

  function touch(id: string, current?: string): void {
    const conversation = conversations.get(id)
    if (conversation === undefined) return
    conversations.set(id, {
      ...conversation,
      ...(current !== undefined && { currentMessageId: current }),
      updatedAt: now(),
    })
  }

  function insert(
    userId: string,
    conversationId: string,
    parentId: string | null,
    input: Partial<StoredMessage> & Pick<StoredMessage, 'role' | 'parts'>,
  ): WriteResult | undefined {
    const conversation = conversations.get(conversationId)
    if (conversation?.userId !== userId) return undefined
    if (input.clientId != null) {
      const existing = [...messages.values()].find(
        m =>
          m.conversationId === conversationId && m.clientId === input.clientId,
      )
      if (existing) return { message: existing, created: false }
    }
    const message: StoredMessage = {
      id: randomUUID(),
      userId,
      conversationId,
      parentId,
      role: input.role,
      parts: input.parts,
      status: input.status ?? 'complete',
      model: null,
      clientId: input.clientId ?? null,
      createdAt: now(),
      updatedAt: now(),
    }
    messages.set(message.id, message)
    touch(conversationId, message.id)
    return { message, created: true }
  }

  function forUser(userId: string): ChatData {
    const own = (id: string) => {
      const conversation = conversations.get(id)
      return conversation?.userId === userId ? conversation : undefined
    }
    return {
      pastedItems: {
        insertMany: (conversationId, items) => {
          if (own(conversationId) === undefined) {
            return Promise.reject(new Error('conversation not found'))
          }
          pastedItems.push(
            ...items.map(item => ({
              userId,
              conversationId,
              originalText: item.originalText,
            })),
          )
          return Promise.resolve(items.map(() => randomUUID()))
        },
      },
      toolCalls: {
        record: input => {
          const message = messages.get(input.messageId)
          if (message?.userId !== userId) return Promise.resolve(undefined)
          const row = {
            userId,
            toolCallId: input.toolCallId,
            name: input.name,
            status: input.status,
            result: input.result,
            origins: input.origins,
            messageId: input.messageId,
          }
          const at = toolCalls.findIndex(
            c =>
              c.messageId === row.messageId && c.toolCallId === row.toolCallId,
          )
          if (at >= 0) toolCalls[at] = row
          else toolCalls.push(row)
          return Promise.resolve(row as never)
        },
      },
      modelCalls: {
        lastChatPromptTokens: (conversationId, { pathMessageIds, after }) => {
          const row = tokenRows
            .filter(
              r =>
                r.userId === userId &&
                r.conversationId === conversationId &&
                r.tokens !== null &&
                pathMessageIds.includes(r.messageId) &&
                (after === null || r.at > after),
            )
            .sort((a, b) => b.at.getTime() - a.at.getTime())[0]
          return Promise.resolve(row?.tokens ?? undefined)
        },
        spentSince: since =>
          Promise.resolve(
            spend
              .filter(row => row.userId === userId && row.at >= since)
              .reduce((sum, row) => sum + (row.cost ?? 0), 0),
          ),
        recorder: {
          open: row => {
            modelCalls.push(row)
            return Promise.resolve(`call-${String(modelCalls.length)}`)
          },
          update: () => Promise.resolve(),
        },
      },
      conversations: {
        create: input => {
          const stamp = now()
          const conversation: Conversation = {
            id: randomUUID(),
            userId,
            title: input?.title ?? null,
            titleSetByUser: input?.title !== undefined,
            currentMessageId: null,
            compactionSummary: null,
            compactedThroughMessageId: null,
            compactedAt: null,
            sessionContext: null,
            archivedAt: null,
            createdAt: stamp,
            updatedAt: stamp,
          }
          conversations.set(conversation.id, conversation)
          return Promise.resolve(conversation)
        },
        list: page =>
          Promise.resolve(
            [...conversations.values()]
              .filter(c => c.userId === userId)
              .sort(
                (a, b) =>
                  b.updatedAt.getTime() - a.updatedAt.getTime() ||
                  b.id.localeCompare(a.id),
              )
              .slice(0, page?.limit ?? 50),
          ),
        get: id => Promise.resolve(own(id)),
        getCompaction: id =>
          Promise.resolve(
            own(id) === undefined
              ? undefined
              : (compactions.get(id) ?? {
                  summary: null,
                  boundaryId: null,
                  compactedAt: null,
                }),
          ),
        saveCompaction: (id, input) => {
          const boundary = messages.get(input.boundaryMessageId)
          if (own(id) === undefined || boundary?.conversationId !== id) {
            return Promise.resolve(false)
          }
          compactions.set(id, {
            summary: input.summary,
            boundaryId: boundary.id,
            compactedAt: now(),
          })
          return Promise.resolve(true)
        },
        view: id => {
          const conversation = own(id)
          if (conversation === undefined) return Promise.resolve(undefined)
          const archive = archived.get(id)
          const path = archive ? [] : pathOf(conversation)
          return Promise.resolve({
            conversation,
            messages: path,
            path,
            problems: [],
            archived: archive !== undefined,
            summary: archive?.summary ?? null,
          })
        },
        rename: (id, title) => {
          const conversation = own(id)
          if (conversation === undefined) return Promise.resolve(undefined)
          const renamed = {
            ...conversation,
            title,
            titleSetByUser: true,
            updatedAt: conversation.updatedAt,
          }
          conversations.set(id, renamed)
          return Promise.resolve(renamed)
        },
        setGeneratedTitle: (id, title) => {
          const conversation = own(id)
          if (
            conversation?.title != null ||
            conversation?.titleSetByUser !== false
          ) {
            return Promise.resolve(false)
          }
          conversations.set(id, { ...conversation, title })
          return Promise.resolve(true)
        },
        delete: id => {
          if (own(id) === undefined) return Promise.resolve(false)
          conversations.delete(id)
          for (const [key, message] of messages) {
            if (message.conversationId === id) messages.delete(key)
          }
          return Promise.resolve(true)
        },
      },
      messages: {
        append: input =>
          Promise.resolve(
            insert(userId, input.conversationId, input.parentId ?? null, {
              ...input,
              parts: [...input.parts] as StoredMessage['parts'],
            }),
          ),
        addSibling: input => {
          const sibling = messages.get(input.siblingOf)
          if (sibling?.userId !== userId) return Promise.resolve(undefined)
          return Promise.resolve(
            insert(userId, sibling.conversationId, sibling.parentId, {
              ...input,
              role: input.role ?? sibling.role,
              parts: [...input.parts] as StoredMessage['parts'],
            }),
          )
        },
        get: id => {
          const message = messages.get(id)
          return Promise.resolve(
            message?.userId === userId ? message : undefined,
          )
        },
        hasReply: id =>
          Promise.resolve(
            [...messages.values()].some(
              m =>
                m.userId === userId &&
                m.parentId === id &&
                m.role === 'assistant',
            ),
          ),
        update: (id, patch) => {
          const message = messages.get(id)
          if (message?.userId !== userId) return Promise.resolve(undefined)
          const updated = {
            ...message,
            ...(patch.parts !== undefined && {
              parts: [...patch.parts] as StoredMessage['parts'],
            }),
            ...(patch.status !== undefined && { status: patch.status }),
            ...(patch.model !== undefined && { model: patch.model }),
          }
          messages.set(id, updated)
          touch(message.conversationId)
          return Promise.resolve(updated)
        },
        countUserMessagesSince: since => {
          const own = [...messages.values()].filter(
            m =>
              m.userId === userId && m.role === 'user' && m.createdAt > since,
          )
          const oldest = own.reduce<Date | null>(
            (min, m) => (min === null || m.createdAt < min ? m.createdAt : min),
            null,
          )
          return Promise.resolve({ count: own.length, oldest })
        },
        readPath: conversationId => {
          const conversation = own(conversationId)
          return Promise.resolve({
            messages: conversation ? pathOf(conversation) : [],
            problems: [],
          })
        },
        getByClientId: (conversationId, clientId) =>
          Promise.resolve(
            [...messages.values()].find(
              m =>
                m.userId === userId &&
                m.conversationId === conversationId &&
                m.clientId === clientId,
            ),
          ),
      },
    }
  }

  return {
    forUser,
    /** Pasted items stored so far, as (user, conversation, text). */
    pastedItems: () => [...pastedItems],
    /** Marks a conversation archived, as the purge will. */
    archive: (id: string, summary: string) => {
      archived.set(id, { summary })
    },
    /** Seeds a model call's cost for the user at a time. */
    addSpend: (userId: string, cost: number | null, at: Date) => {
      spend.push({ userId, cost, at })
    },
    /** Seeds a user message created at a time. */
    addUserMessageAt: (userId: string, conversationId: string, at: Date) => {
      const message: StoredMessage = {
        id: randomUUID(),
        userId,
        conversationId,
        parentId: null,
        role: 'user',
        parts: [],
        status: 'complete',
        model: null,
        clientId: null,
        createdAt: at,
        updatedAt: at,
      }
      messages.set(message.id, message)
    },
    /** Seeds the prompt size of a chat call that answered a message. */
    addChatTokens: (
      userId: string,
      conversationId: string,
      messageId: string,
      tokens: number | null,
    ) => {
      tokenRows.push({ userId, conversationId, messageId, tokens, at: now() })
    },
    toolCalls: () => toolCalls,
    modelCalls: () => modelCalls,
    /** Test access to the stored rows. */
    allMessages: () => [...messages.values()],
    setStatus: (id: string, status: StoredMessage['status']) => {
      const message = messages.get(id)
      if (message) messages.set(id, { ...message, status })
    },
  }
}
