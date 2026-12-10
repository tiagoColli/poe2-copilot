import { memoryChangeSchema, type MemoryChange } from '@poe2/core'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import {
  conversations,
  conversationSummaries,
  memoryReviews,
  messages,
} from '../schema/index.ts'
import { scoped } from './scope.ts'

/** Failures after which a review of the same quiet period is left alone. */
export const MAX_REVIEW_ATTEMPTS = 3

/** The most changes `untoldChanges` hands back at once. */
export const UNTOLD_SAFETY_LIMIT = 50

/** A summary whose quiet period has no finished review yet. */
export type SummaryToReview = {
  conversationId: string
  userId: string
  /** The summary's `covered_until` as the database wrote it, to the microsecond. */
  coveredUntil: string
}

/**
 * Summaries that have no `done` or `failed` review for their
 * (conversation, `covered_until`), a `retry` one only below the attempt
 * limit, oldest first. A user who already has `perUserPerDay` reviews finished
 * on the UTC day of `now` gets no more today; within one call a user also gets
 * only the slots they have left.
 */
export async function findSummariesToReview(
  db: Db,
  {
    limit,
    perUserPerDay,
    now,
  }: { limit: number; perUserPerDay: number; now: Date },
): Promise<SummaryToReview[]> {
  const dayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  )
  const result = await db.execute<SummaryToReview>(sql`
    with open as (
      select s.conversation_id, s.user_id, s.covered_until,
             row_number() over (
               partition by s.user_id
               order by s.covered_until asc, s.conversation_id asc
             ) as rank,
             (select count(*) from ${memoryReviews} d
              where d.user_id = s.user_id
                and d.status in ('done', 'failed')
                and d.reviewed_at >= ${dayStart.toISOString()}::timestamptz
             ) as today
      from ${conversationSummaries} s
      left join ${memoryReviews} r
        on r.conversation_id = s.conversation_id
       and r.covered_until = s.covered_until
      where r.id is null
         or (r.status = 'retry' and r.attempts < ${MAX_REVIEW_ATTEMPTS})
    )
    select conversation_id as "conversationId", user_id as "userId",
           covered_until::text as "coveredUntil"
    from open
    where rank + today <= ${perUserPerDay}
    order by covered_until asc, conversation_id asc
    limit ${limit}
  `)
  return result.rows
}

/** The newest finished review of the conversation that covers an earlier period, as its `covered_until` text. */
export async function previousReviewCoveredUntil(
  db: Db,
  { conversationId, before }: { conversationId: string; before: string },
): Promise<string | undefined> {
  const result = await db.execute<{ coveredUntil: string }>(sql`
    select max(covered_until)::text as "coveredUntil"
    from ${memoryReviews}
    where conversation_id = ${conversationId}
      and status = 'done'
      and covered_until < ${before}::timestamptz
  `)
  return result.rows[0]?.coveredUntil ?? undefined
}

/**
 * The ids of the conversation's messages created after `after`, compared in
 * SQL so a message made in the same millisecond but later still counts.
 */
export async function messageIdsAfter(
  db: Db,
  {
    conversationId,
    userId,
    after,
  }: { conversationId: string; userId: string; after: string },
): Promise<Set<string>> {
  const rows = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        scoped(messages.userId, userId),
        sql`${messages.createdAt} > ${after}::timestamptz`,
      ),
    )
  return new Set(rows.map(row => row.id))
}

/** Counts a failed attempt of a review; the third failure makes it `failed`. */
export async function recordReviewFailure(
  db: Db,
  input: SummaryToReview,
): Promise<{ attempts: number; status: 'retry' | 'failed' }> {
  const result = await db.execute<{
    attempts: number
    status: 'retry' | 'failed'
  }>(sql`
    insert into ${memoryReviews}
      (user_id, conversation_id, covered_until, status, attempts)
    select ${conversations.userId}, ${conversations.id},
           ${input.coveredUntil}::timestamptz, 'retry', 1
    from ${conversations}
    where ${conversations.id} = ${input.conversationId}
      and ${conversations.userId} = ${input.userId}
    on conflict (conversation_id, covered_until) do update
      set attempts = ${memoryReviews.attempts} + 1,
          status = case when ${memoryReviews.attempts} + 1 >= ${MAX_REVIEW_ATTEMPTS}
                        then 'failed' else 'retry' end,
          reviewed_at = case when ${memoryReviews.attempts} + 1 >= ${MAX_REVIEW_ATTEMPTS}
                             then now() else null end,
          updated_at = now()
      where ${memoryReviews.status} = 'retry'
    returning attempts, status
  `)
  const row = result.rows[0]
  if (row === undefined)
    return { attempts: MAX_REVIEW_ATTEMPTS, status: 'failed' }
  return row
}

export type UntoldChanges = {
  /** The reviews the changes came from; pass them to `markTold`. */
  reviewIds: string[]
  /** Oldest first. */
  changes: MemoryChange[]
  /** Reviews whose stored changes did not parse and were left out. */
  problems: number
}

/** The user's reviews with changes not yet told, as the user layer reads them. */
export function createMemoryReviewsRepository(db: Db, userId: string) {
  return {
    /**
     * Changes of finished reviews not yet told, oldest first, at most 50
     * (a safety limit; the notice shows 10). Every review it reads from is in
     * `reviewIds`, so `markTold` covers them all.
     */
    async untoldChanges(): Promise<UntoldChanges> {
      const rows = await db
        .select({ id: memoryReviews.id, changes: memoryReviews.changes })
        .from(memoryReviews)
        .where(
          and(
            scoped(memoryReviews.userId, userId),
            eq(memoryReviews.status, 'done'),
            isNull(memoryReviews.toldAt),
            sql`jsonb_array_length(${memoryReviews.changes}) > 0`,
          ),
        )
        .orderBy(memoryReviews.reviewedAt, memoryReviews.id)
      const out: UntoldChanges = { reviewIds: [], changes: [], problems: 0 }
      for (const row of rows) {
        const parsed = memoryChangeSchema.array().safeParse(row.changes)
        if (!parsed.success) {
          out.problems += 1
          continue
        }
        if (out.changes.length >= UNTOLD_SAFETY_LIMIT) break
        out.reviewIds.push(row.id)
        out.changes.push(...parsed.data)
      }
      out.changes.length = Math.min(out.changes.length, UNTOLD_SAFETY_LIMIT)
      return out
    },

    /** Marks reviews of this user as told; another user's ids change nothing. */
    async markTold(reviewIds: readonly string[]): Promise<number> {
      if (reviewIds.length === 0) return 0
      const rows = await db
        .update(memoryReviews)
        .set({ toldAt: sql`now()` })
        .where(
          and(
            scoped(memoryReviews.userId, userId),
            inArray(memoryReviews.id, [...reviewIds]),
            isNull(memoryReviews.toldAt),
          ),
        )
        .returning({ id: memoryReviews.id })
      return rows.length
    },
  }
}

export type MemoryReviewsRepository = ReturnType<
  typeof createMemoryReviewsRepository
>
