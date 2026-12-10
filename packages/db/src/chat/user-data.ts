import type { Logger, ParsedItem } from '@poe2/core'
import {
  and,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  min,
  sql,
} from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../client.ts'
import {
  conversations,
  conversationSummaries,
  messageFeedback,
  messages,
  modelCalls,
  pastedItems,
  toolCalls,
  type FeedbackRating,
  type MessageRole,
  type ToolCallStatus,
} from '../schema/index.ts'
import type { MessageStatus } from '@poe2/shapes'
import type { Origin } from '@poe2/shapes'
import type { Conversation, ConversationView } from './conversation-view.ts'
import {
  blankDeletedMemories,
  createMemoryRepository,
  lockMemory,
} from './memory.ts'
import { createMemoryReviewsRepository } from './memory-reviews.ts'
import { createReportsRepository } from './reports.ts'
import { userModelCallRecorder } from './model-calls.ts'
import { checkedParts } from './parts.ts'
import {
  conversationOf,
  readPathFor,
  readPathTo,
  type PathResult,
  type StoredMessage,
} from './read-path.ts'
import { scoped, type UserRef } from './scope.ts'

export const CONVERSATION_PAGE_SIZE = 50

export type { Conversation, ConversationView }

export type NewMessage = {
  role: MessageRole
  parts: readonly unknown[]
  status?: MessageStatus
  model?: string
  clientId?: string
}

export type AppendInput = NewMessage & {
  conversationId: string
  parentId?: string
}

export type SiblingInput = Partial<NewMessage> & {
  /** The message this one is an alternative to: same parent, same conversation. */
  siblingOf: string
  parts: readonly unknown[]
}

/** The summary that stands in for a conversation's older messages, and where it ends. */
export type StoredCompaction = {
  summary: string | null
  /** The last message the summary covers; null means no summary. */
  boundaryId: string | null
  compactedAt: Date | null
}

/** Where a message is and what state it is in. */
export type MessageHead = {
  id: string
  conversationId: string
  role: MessageRole
  status: MessageStatus
}

export type WriteResult = { message: StoredMessage; created: boolean }

export type ToolCallInput = {
  conversationId: string
  messageId: string
  toolCallId: string
  name: string
  arguments: unknown
  result?: unknown
  status?: ToolCallStatus
  durationMs?: number
  origins?: Origin[]
}

export type ToolCallPatch = {
  result?: unknown
  status?: ToolCallStatus
  durationMs?: number
  origins?: Origin[]
}

export type UserData = ReturnType<typeof createUserData>

export type UserDataOptions = { logger?: Logger }

/**
 * Everything a request handler or a tool may read or write of user-owned
 * tables, built for one user: every query carries that user's id. Tables are
 * reached only through this, never through `db`.
 */
export function createUserData(
  db: Db,
  user: UserRef,
  options: UserDataOptions = {},
) {
  const userId = user.id
  const { logger } = options

  async function readMessage(tx: Db, id: string) {
    const [row] = await tx
      .select()
      .from(messages)
      .where(and(eq(messages.id, id), scoped(messages.userId, userId)))
    return row
  }

  async function touch(tx: Db, conversationId: string, current?: string) {
    await tx
      .update(conversations)
      .set(
        current === undefined
          ? { updatedAt: new Date() }
          : { currentMessageId: current, updatedAt: new Date() },
      )
      .where(
        and(
          eq(conversations.id, conversationId),
          scoped(conversations.userId, userId),
        ),
      )
  }

  /**
   * The user's conversation, locked against a purge, or undefined when it is not
   * theirs or is archived. `no key update`, not `share`: a writer then updates the
   * row, and two share holders would deadlock doing so.
   */
  async function openConversation(tx: Db, conversationId: string) {
    const [row] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          eq(conversations.id, conversationId),
          scoped(conversations.userId, userId),
          isNull(conversations.archivedAt),
        ),
      )
      .for('no key update')
    return row
  }

  async function withParts(
    row: typeof messages.$inferSelect,
  ): Promise<StoredMessage> {
    return { ...row, parts: await checkedParts(row.role, row.parts) }
  }

  async function insertMessage(
    conversationId: string,
    parentId: string | null,
    input: NewMessage,
  ): Promise<WriteResult | undefined> {
    const parts = await checkedParts(input.role, input.parts)
    return db.transaction(async tx => {
      if (!(await openConversation(tx, conversationId))) return undefined
      if (parentId !== null) {
        const parent = await readMessage(tx, parentId)
        if (parent?.conversationId !== conversationId) return undefined
      }
      const [inserted] = await tx
        .insert(messages)
        .values({
          userId,
          conversationId,
          parentId,
          role: input.role,
          parts,
          ...(input.status === undefined ? {} : { status: input.status }),
          model: input.model ?? null,
          clientId: input.clientId ?? null,
        })
        .onConflictDoNothing({
          target: [messages.conversationId, messages.clientId],
        })
        .returning()
      if (inserted === undefined) {
        const [existing] = await tx
          .select()
          .from(messages)
          .where(
            and(
              scoped(messages.userId, userId),
              eq(messages.conversationId, conversationId),
              eq(messages.clientId, input.clientId ?? ''),
            ),
          )
        if (existing === undefined) return undefined
        return { message: await withParts(existing), created: false }
      }
      await touch(tx, conversationId, inserted.id)
      return { message: { ...inserted, parts }, created: true }
    })
  }

  const conversationsRepo = {
    async create(input: { title?: string } = {}): Promise<Conversation> {
      const [row] = await db
        .insert(conversations)
        .values({ userId, title: input.title ?? null })
        .returning()
      if (row === undefined) throw new Error('the insert returned no row')
      return row
    },

    async list(page: { limit?: number } = {}): Promise<Conversation[]> {
      return db
        .select()
        .from(conversations)
        .where(scoped(conversations.userId, userId))
        .orderBy(desc(conversations.updatedAt), desc(conversations.id))
        .limit(page.limit ?? CONVERSATION_PAGE_SIZE)
    },

    async get(id: string): Promise<Conversation | undefined> {
      return conversationOf(db, userId, id)
    },

    async rename(id: string, title: string): Promise<Conversation | undefined> {
      const [row] = await db
        .update(conversations)
        .set({ title, titleSetByUser: true })
        .where(
          and(eq(conversations.id, id), scoped(conversations.userId, userId)),
        )
        .returning()
      return row
    },

    /** Sets a generated title only if the user has not named it. */
    async setGeneratedTitle(id: string, title: string): Promise<boolean> {
      const rows = await db
        .update(conversations)
        .set({ title })
        .where(
          and(
            eq(conversations.id, id),
            scoped(conversations.userId, userId),
            isNull(conversations.title),
            eq(conversations.titleSetByUser, false),
          ),
        )
        .returning({ id: conversations.id })
      return rows.length > 0
    },

    async delete(id: string): Promise<boolean> {
      const rows = await db
        .delete(conversations)
        .where(
          and(eq(conversations.id, id), scoped(conversations.userId, userId)),
        )
        .returning({ id: conversations.id })
      return rows.length > 0
    },

    /**
     * Stores the session block once: only while none is stored. False when one
     * already was, or the conversation is not this user's. `memoryTexts` are the
     * memories the block was built from; any that was deleted since is blanked
     * in the stored block, under the memory lock that a delete holds.
     */
    async setSessionContext(
      id: string,
      value: unknown,
      memoryTexts: readonly string[] = [],
    ): Promise<boolean> {
      return db.transaction(async tx => {
        await lockMemory(tx, userId)
        const rows = await tx
          .update(conversations)
          .set({ sessionContext: value })
          .where(
            and(
              eq(conversations.id, id),
              scoped(conversations.userId, userId),
              isNull(conversations.sessionContext),
            ),
          )
          .returning({ id: conversations.id })
        if (rows.length === 0) return false
        await blankDeletedMemories(tx, userId, id, memoryTexts)
        return true
      })
    },

    async getCompaction(id: string): Promise<StoredCompaction | undefined> {
      const row = await conversationOf(db, userId, id)
      if (row === undefined) return undefined
      return {
        summary: row.compactionSummary,
        boundaryId: row.compactedThroughMessageId,
        compactedAt: row.compactedAt,
      }
    },

    /** Stores a summary and its boundary; the boundary must be a message of this conversation. */
    async saveCompaction(
      id: string,
      input: { summary: string; boundaryMessageId: string },
    ): Promise<boolean> {
      return db.transaction(async tx => {
        const boundary = await readMessage(tx, input.boundaryMessageId)
        if (boundary?.conversationId !== id) return false
        const rows = await tx
          .update(conversations)
          .set({
            compactionSummary: input.summary,
            compactedThroughMessageId: boundary.id,
            compactedAt: sql`now()`,
          })
          .where(
            and(eq(conversations.id, id), scoped(conversations.userId, userId)),
          )
          .returning({ id: conversations.id })
        return rows.length > 0
      })
    },

    async view(id: string): Promise<ConversationView | undefined> {
      const conversation = await conversationOf(db, userId, id)
      if (conversation === undefined) return undefined
      if (conversation.archivedAt !== null) {
        const [row] = await db
          .select({ summary: conversationSummaries.summary })
          .from(conversationSummaries)
          .where(
            and(
              eq(conversationSummaries.conversationId, id),
              scoped(conversationSummaries.userId, userId),
            ),
          )
        return {
          conversation,
          messages: [],
          path: [],
          problems: [],
          archived: true,
          summary: row?.summary ?? null,
        }
      }
      const read = await readPathFor(db, userId, id, logger)
      return {
        conversation,
        messages: read.messages,
        path: read.messages,
        problems: read.problems,
        archived: false,
        summary: null,
      }
    },
  }

  const summariesRepo = {
    /**
     * The newest summary, by `covered_until`, of another conversation of this
     * user: its text and the day it covers, or none.
     */
    async latestExcept(
      conversationId: string,
    ): Promise<{ summary: string; coveredUntil: string } | undefined> {
      const result = await db.execute<{
        summary: string
        coveredUntil: string
      }>(sql`
        select ${conversationSummaries.summary} as summary,
               ${conversationSummaries.coveredUntil}::text as "coveredUntil"
        from ${conversationSummaries}
        where ${scoped(conversationSummaries.userId, userId)}
          and ${conversationSummaries.conversationId} <> ${conversationId}::uuid
        order by ${conversationSummaries.coveredUntil} desc,
                 ${conversationSummaries.id} desc
        limit 1
      `)
      return result.rows[0]
    },
  }

  const messagesRepo = {
    /** Adds a message after `parentId` and makes it the current one. A repeated `clientId` changes nothing. */
    async append(input: AppendInput): Promise<WriteResult | undefined> {
      return insertMessage(input.conversationId, input.parentId ?? null, input)
    },

    /** An edit or a regenerate: a new message under the same parent as `siblingOf`; nothing is deleted. */
    async addSibling(input: SiblingInput): Promise<WriteResult | undefined> {
      const sibling = await readMessage(db, input.siblingOf)
      if (sibling === undefined) return undefined
      return insertMessage(sibling.conversationId, sibling.parentId, {
        ...input,
        role: input.role ?? sibling.role,
      })
    },

    async update(
      id: string,
      patch: {
        parts?: readonly unknown[]
        status?: MessageStatus
        model?: string
      },
    ): Promise<StoredMessage | undefined> {
      const existing = await readMessage(db, id)
      if (existing === undefined) return undefined
      const parts =
        patch.parts === undefined
          ? undefined
          : await checkedParts(existing.role, patch.parts)
      return db.transaction(async tx => {
        const [row] = await tx
          .update(messages)
          .set({
            ...(parts === undefined ? {} : { parts }),
            ...(patch.status === undefined ? {} : { status: patch.status }),
            ...(patch.model === undefined ? {} : { model: patch.model }),
          })
          .where(and(eq(messages.id, id), scoped(messages.userId, userId)))
          .returning()
        if (row === undefined) return undefined
        await touch(tx, row.conversationId)
        return withParts(row)
      })
    },

    async get(id: string): Promise<StoredMessage | undefined> {
      const row = await readMessage(db, id)
      return row === undefined ? undefined : withParts(row)
    },

    /** The message a client id was stored as in this conversation, if any. */
    async getByClientId(
      conversationId: string,
      clientId: string,
    ): Promise<StoredMessage | undefined> {
      const [row] = await db
        .select()
        .from(messages)
        .where(
          and(
            scoped(messages.userId, userId),
            eq(messages.conversationId, conversationId),
            eq(messages.clientId, clientId),
          ),
        )
      return row === undefined ? undefined : withParts(row)
    },

    /** Whether any answer (of any status) was stored under this message. */
    async hasReply(messageId: string): Promise<boolean> {
      const [row] = await db
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            scoped(messages.userId, userId),
            eq(messages.parentId, messageId),
            eq(messages.role, 'assistant'),
          ),
        )
        .limit(1)
      return row !== undefined
    },

    async readPath(conversationId: string): Promise<PathResult> {
      return readPathFor(db, userId, conversationId, logger)
    },

    /** The messages from the first to this one, parents followed: an older branch reads as its own path. Empty when the message is not this user's. */
    async pathTo(messageId: string): Promise<PathResult> {
      const row = await readMessage(db, messageId)
      if (row === undefined) return { messages: [], problems: [] }
      return readPathTo(db, userId, row.conversationId, row.id, logger)
    },

    /** The message's place and state, without reading its parts: a stored answer whose parts no longer validate still has a head. */
    async head(messageId: string): Promise<MessageHead | undefined> {
      const row = await readMessage(db, messageId)
      if (row === undefined) return undefined
      return {
        id: row.id,
        conversationId: row.conversationId,
        role: row.role,
        status: row.status,
      }
    },

    /** How many messages the user sent after `since`, and when the oldest of them was sent. */
    async countUserMessagesSince(
      since: Date,
    ): Promise<{ count: number; oldest: Date | null }> {
      const [row] = await db
        .select({ count: count(), oldest: min(messages.createdAt) })
        .from(messages)
        .where(
          and(
            scoped(messages.userId, userId),
            eq(messages.role, 'user'),
            gt(messages.createdAt, since),
          ),
        )
      return { count: row?.count ?? 0, oldest: row?.oldest ?? null }
    },
  }

  const toolCallsRepo = {
    /** Writes a call, or updates it when the message already has one with this tool call id. */
    async record(
      input: ToolCallInput,
    ): Promise<typeof toolCalls.$inferSelect | undefined> {
      const message = await readMessage(db, input.messageId)
      if (message?.conversationId !== input.conversationId) return undefined
      if (!(await openConversation(db, input.conversationId))) return undefined
      const values = {
        result: input.result ?? null,
        ...(input.status === undefined ? {} : { status: input.status }),
        durationMs: input.durationMs ?? null,
        ...(input.origins === undefined ? {} : { origins: input.origins }),
      }
      const [row] = await db
        .insert(toolCalls)
        .values({
          userId,
          conversationId: input.conversationId,
          messageId: input.messageId,
          toolCallId: input.toolCallId,
          name: input.name,
          arguments: input.arguments,
          ...values,
        })
        .onConflictDoUpdate({
          target: [toolCalls.messageId, toolCalls.toolCallId],
          set: { name: input.name, arguments: input.arguments, ...values },
          setWhere: scoped(toolCalls.userId, userId),
        })
        .returning()
      return row
    },

    async update(
      id: string,
      patch: ToolCallPatch,
    ): Promise<typeof toolCalls.$inferSelect | undefined> {
      const [row] = await db
        .update(toolCalls)
        .set({
          ...(patch.result === undefined ? {} : { result: patch.result }),
          ...(patch.status === undefined ? {} : { status: patch.status }),
          ...(patch.durationMs === undefined
            ? {}
            : { durationMs: patch.durationMs }),
          ...(patch.origins === undefined ? {} : { origins: patch.origins }),
        })
        .where(and(eq(toolCalls.id, id), scoped(toolCalls.userId, userId)))
        .returning()
      return row
    },

    async listFor(messageId: string) {
      return db
        .select()
        .from(toolCalls)
        .where(
          and(
            eq(toolCalls.messageId, messageId),
            scoped(toolCalls.userId, userId),
          ),
        )
        .orderBy(toolCalls.createdAt, toolCalls.id)
    },
  }

  const feedbackRepo = {
    /** One rating per user and message; a second call replaces it. */
    async set(
      messageId: string,
      rating: FeedbackRating,
    ): Promise<typeof messageFeedback.$inferSelect | undefined> {
      if ((await readMessage(db, messageId)) === undefined) return undefined
      const [row] = await db
        .insert(messageFeedback)
        .values({ userId, messageId, rating })
        .onConflictDoUpdate({
          target: [messageFeedback.userId, messageFeedback.messageId],
          set: { rating },
        })
        .returning()
      return row
    },

    async clear(messageId: string): Promise<boolean> {
      const rows = await db
        .delete(messageFeedback)
        .where(
          and(
            eq(messageFeedback.messageId, messageId),
            scoped(messageFeedback.userId, userId),
          ),
        )
        .returning({ id: messageFeedback.id })
      return rows.length > 0
    },

    /** This user's ratings of the answers of one conversation, oldest first. */
    async listForConversation(
      conversationId: string,
    ): Promise<{ messageId: string; rating: FeedbackRating }[]> {
      return db
        .select({
          messageId: messageFeedback.messageId,
          rating: messageFeedback.rating,
        })
        .from(messageFeedback)
        .innerJoin(messages, eq(messages.id, messageFeedback.messageId))
        .where(
          and(
            scoped(messageFeedback.userId, userId),
            scoped(messages.userId, userId),
            eq(messages.conversationId, conversationId),
          ),
        )
        .orderBy(messageFeedback.createdAt, messageFeedback.id)
    },

    async get(messageId: string) {
      const [row] = await db
        .select()
        .from(messageFeedback)
        .where(
          and(
            eq(messageFeedback.messageId, messageId),
            scoped(messageFeedback.userId, userId),
          ),
        )
      return row
    },
  }

  const pastedItemsRepo = {
    /** Stores items in order and answers their ids in the same order. */
    async insertMany(
      conversationId: string,
      items: readonly { originalText: string; parsed: ParsedItem }[],
    ): Promise<string[]> {
      if (items.length === 0) return []
      return db.transaction(async tx => {
        if (!(await openConversation(tx, conversationId))) {
          throw new Error('conversation not found')
        }
        const rows = await tx
          .insert(pastedItems)
          .values(items.map(item => ({ ...item, userId, conversationId })))
          .returning({ id: pastedItems.id })
        return rows.map(row => row.id)
      })
    },

    /** An unknown, malformed or foreign id all answer undefined. */
    async get(itemId: string) {
      if (!z.uuid().safeParse(itemId).success) return undefined
      const [row] = await db
        .select()
        .from(pastedItems)
        .where(
          and(eq(pastedItems.id, itemId), scoped(pastedItems.userId, userId)),
        )
      return row
    },
  }

  const modelCallsRepo = {
    recorder: userModelCallRecorder(db, userId),

    async listSince(since: Date) {
      return db
        .select()
        .from(modelCalls)
        .where(
          and(
            scoped(modelCalls.userId, userId),
            gte(modelCalls.createdAt, since),
          ),
        )
        .orderBy(desc(modelCalls.createdAt), desc(modelCalls.id))
    },

    /**
     * The prompt tokens of the newest chat call that counts as this
     * conversation's size: one with a token count, answering a message on the
     * current path, made after the last compaction (`after`). None: unknown.
     */
    async lastChatPromptTokens(
      conversationId: string,
      {
        pathMessageIds,
        after,
      }: { pathMessageIds: readonly string[]; after: Date | null },
    ): Promise<number | undefined> {
      if (pathMessageIds.length === 0) return undefined
      const [row] = await db
        .select({ tokens: modelCalls.inputTokens })
        .from(modelCalls)
        .where(
          and(
            scoped(modelCalls.userId, userId),
            eq(modelCalls.conversationId, conversationId),
            eq(modelCalls.purpose, 'chat'),
            isNotNull(modelCalls.inputTokens),
            inArray(modelCalls.messageId, [...pathMessageIds]),
            after === null ? undefined : gt(modelCalls.createdAt, after),
          ),
        )
        .orderBy(desc(modelCalls.createdAt), desc(modelCalls.id))
        .limit(1)
      return row?.tokens ?? undefined
    },

    /** What the user's calls cost since `since`; a call with no cost yet counts as 0. */
    async spentSince(since: Date): Promise<number> {
      const [row] = await db
        .select({
          total: sql<string>`coalesce(sum(${modelCalls.cost}), 0)`.mapWith(
            Number,
          ),
        })
        .from(modelCalls)
        .where(
          and(
            scoped(modelCalls.userId, userId),
            gte(modelCalls.createdAt, since),
          ),
        )
      return row?.total ?? 0
    },
  }

  return {
    conversations: conversationsRepo,
    messages: messagesRepo,
    toolCalls: toolCallsRepo,
    feedback: feedbackRepo,
    pastedItems: pastedItemsRepo,
    modelCalls: modelCallsRepo,
    summaries: summariesRepo,
    reports: createReportsRepository(db, userId, logger),
    memory: createMemoryRepository(db, userId),
    memoryReviews: createMemoryReviewsRepository(db, userId),
  }
}
