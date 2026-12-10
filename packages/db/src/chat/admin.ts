import type { Logger } from '@poe2/core'
import { asc, desc, eq, gte, sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { conversations, modelCalls } from '../schema/index.ts'
import { CONVERSATION_PAGE_SIZE, type Conversation } from './user-data.ts'
import { readPathFor, type PathResult } from './read-path.ts'
import { ForbiddenError } from './scope.ts'
import {
  conversationIdsOf,
  listAllUsers,
  pageConversations,
  pageReports,
  readConversationDetail,
  readReportById,
} from './admin-reads.ts'
import { deleteUserWithData, previewUserDeletion } from './delete-user.ts'

export type AdminUser = { id: string; role: string }

export type AdminData = ReturnType<typeof createAdminData>

/**
 * The admin read path: any user's conversations. The first of the two named
 * exceptions to the user layer. A member's session cannot build it.
 */
export function createAdminData(
  db: Db,
  admin: AdminUser,
  options: { logger?: Logger } = {},
) {
  if (admin.role !== 'admin') {
    throw new ForbiddenError('the admin read path needs an admin')
  }
  return {
    /** What deleting the user would remove. */
    previewUserDeletion: (userId: string) => previewUserDeletion(db, userId),

    /** Deletes a user, their data and invite; never the admin themselves. */
    deleteUser: (userId: string) =>
      deleteUserWithData(db, {
        userId,
        actorId: admin.id,
        ...(options.logger === undefined ? {} : { logger: options.logger }),
      }),

    /** Conversations of every user, or one user's, newest activity first, with cost. */
    pageConversations: (input: Parameters<typeof pageConversations>[1]) =>
      pageConversations(db, input),

    /** One conversation with every step. */
    conversationDetail: (id: string) =>
      readConversationDetail(db, id, options.logger),

    pageReports: (input: Parameters<typeof pageReports>[1]) =>
      pageReports(db, input),

    readReport: (id: string) => readReportById(db, id),

    listUsers: () => listAllUsers(db),

    /** The conversations of a user, so a delete can stop their running turns first. */
    conversationIdsOf: (userId: string) => conversationIdsOf(db, [userId]),

    async conversation(
      id: string,
    ): Promise<({ conversation: Conversation } & PathResult) | undefined> {
      const [conversation] = await db
        .select()
        .from(conversations)
        .where(eq(conversations.id, id))
      if (conversation === undefined) return undefined
      const path = await readPathFor(
        db,
        conversation.userId,
        id,
        options.logger,
      )
      return { conversation, ...path }
    },

    async listConversations(input: {
      userId: string
      limit?: number
    }): Promise<Conversation[]> {
      return db
        .select()
        .from(conversations)
        .where(eq(conversations.userId, input.userId))
        .orderBy(desc(conversations.updatedAt), desc(conversations.id))
        .limit(input.limit ?? CONVERSATION_PAGE_SIZE)
    },

    /**
     * What each user's model calls cost since `since`, biggest first. Calls
     * with no user (background jobs, deleted users) are one row with a null
     * `userId`: the unattributed bucket.
     */
    async spentByUser(
      since: Date,
    ): Promise<{ userId: string | null; spent: number }[]> {
      const spent = sql<string>`coalesce(sum(${modelCalls.cost}), 0)`.mapWith(
        Number,
      )
      return db
        .select({ userId: modelCalls.userId, spent })
        .from(modelCalls)
        .where(gte(modelCalls.createdAt, since))
        .groupBy(modelCalls.userId)
        .orderBy(desc(spent), asc(modelCalls.userId))
    },
  }
}
