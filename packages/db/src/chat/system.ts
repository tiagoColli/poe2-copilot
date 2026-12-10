import type { Logger } from '@poe2/core'
import { and, eq, inArray } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { messages, toolCalls, users } from '../schema/index.ts'
import { normaliseEmail } from '../invites.ts'
import { deleteUserWithData, previewUserDeletion } from './delete-user.ts'
import { findPurgeableConversations, purgeConversations } from './retention.ts'
import { applyReview } from './memory-apply.ts'
import { markReportEvalCase } from './reports.ts'
import {
  findSummariesToReview,
  messageIdsAfter,
  previousReviewCoveredUntil,
  recordReviewFailure,
} from './memory-reviews.ts'
import { findDueConversations, saveConversationSummary } from './summaries.ts'

export type SystemData = ReturnType<typeof createSystemData>

/**
 * Work that belongs to no user: the second named exception to the user
 * layer. Only the chat entry point at startup and the jobs build it; a
 * session never reaches it.
 */
export function createSystemData(db: Db, options: { logger?: Logger } = {}) {
  return {
    async userByEmail(
      email: string,
    ): Promise<{ id: string; email: string; role: string } | undefined> {
      const [user] = await db
        .select({ id: users.id, email: users.email, role: users.role })
        .from(users)
        .where(eq(users.email, normaliseEmail(email)))
      return user
    },

    previewUserDeletion: (userId: string) => previewUserDeletion(db, userId),

    /** What the daily purge reads and writes. */
    retention: {
      findPurgeable: (
        input: Parameters<typeof findPurgeableConversations>[1],
      ) => findPurgeableConversations(db, input),
      purge: (
        ids: readonly string[],
        input: Parameters<typeof purgeConversations>[2],
      ) => purgeConversations(db, ids, input),
    },

    /** What the summary job reads and writes: it belongs to no user's session. */
    summaries: {
      findDue: (input: Parameters<typeof findDueConversations>[1]) =>
        findDueConversations(db, input),
      save: (input: Parameters<typeof saveConversationSummary>[1]) =>
        saveConversationSummary(db, input),
    },

    /** What the automatic memory pass reads and writes: it belongs to no user's session. */
    memoryReviews: {
      findToReview: (input: Parameters<typeof findSummariesToReview>[1]) =>
        findSummariesToReview(db, input),
      previousCoveredUntil: (
        input: Parameters<typeof previousReviewCoveredUntil>[1],
      ) => previousReviewCoveredUntil(db, input),
      messageIdsAfter: (input: Parameters<typeof messageIdsAfter>[1]) =>
        messageIdsAfter(db, input),
      recordFailure: (input: Parameters<typeof recordReviewFailure>[1]) =>
        recordReviewFailure(db, input),
      apply: (input: Parameters<typeof applyReview>[1], now?: Date) =>
        applyReview(db, input, now),
    },

    /** Marks a report as turned into an eval case, or clears the mark; hand-run. */
    markReportEvalCase: (reportId: string, caseId: string | null) =>
      markReportEvalCase(db, reportId, caseId, options.logger),

    /** The script's door: no actor, so only the unknown-user and last-admin refusals apply. */
    deleteUser: (userId: string) =>
      deleteUserWithData(db, {
        userId,
        ...(options.logger === undefined ? {} : { logger: options.logger }),
      }),

    /**
     * A restart found these messages still streaming: no process is writing
     * them any more. They become `interrupted`, and so do the running tool
     * calls of those messages.
     */
    async interruptStreamingMessages(): Promise<{
      messages: number
      toolCalls: number
    }> {
      return db.transaction(async tx => {
        const interrupted = await tx
          .update(messages)
          .set({ status: 'interrupted' })
          .where(eq(messages.status, 'streaming'))
          .returning({ id: messages.id })
        if (interrupted.length === 0) return { messages: 0, toolCalls: 0 }
        const calls = await tx
          .update(toolCalls)
          .set({ status: 'interrupted' })
          .where(
            and(
              eq(toolCalls.status, 'running'),
              inArray(
                toolCalls.messageId,
                interrupted.map(row => row.id),
              ),
            ),
          )
          .returning({ id: toolCalls.id })
        return { messages: interrupted.length, toolCalls: calls.length }
      })
    },
  }
}
