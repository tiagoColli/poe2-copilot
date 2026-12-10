import { memoryTextSchema, POE2_REALM, type MemoryChange } from '@poe2/core'
import { and, eq, sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import {
  conversations,
  leagues,
  memoryReviews,
  userMemory,
} from '../schema/index.ts'
import { lockMemory } from './memory.ts'
import { scoped } from './scope.ts'

/** A change the reviewer approved, with rows named by id (the pass maps its refs to ids first). */
export type ReviewChange =
  | { action: 'add'; text: string; league?: string | undefined }
  | { action: 'update'; id: string; text: string }
  | { action: 'remove'; id: string }

export type ApplyReviewInput = {
  userId: string
  conversationId: string
  /** The summary's `covered_until` text; names the review row. */
  coveredUntil: string
  /** The most entries the list may hold. */
  limit: number
  changes: readonly ReviewChange[]
}

export type ApplyReviewResult = {
  /** What was actually changed. */
  changes: MemoryChange[]
  /** Adds dropped because the list was full. */
  skippedLimit: number
}

/**
 * Applies approved changes to the user's list and writes the review as `done`,
 * in one transaction under the user's memory lock: removes first, then
 * updates, then adds, so a remove frees a slot for an add. The format rules
 * and the limit apply to every write; a change that does not apply is dropped.
 */
export async function applyReview(
  db: Db,
  input: ApplyReviewInput,
  now: Date = new Date(),
): Promise<ApplyReviewResult> {
  const { userId } = input
  return db.transaction(async tx => {
    const [conversation] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          eq(conversations.id, input.conversationId),
          scoped(conversations.userId, userId),
        ),
      )
    if (conversation === undefined) return { changes: [], skippedLimit: 0 }
    await lockMemory(tx, userId)
    const finished = await tx.execute(sql`
      select 1 from ${memoryReviews}
      where ${memoryReviews.conversationId} = ${input.conversationId}
        and ${memoryReviews.coveredUntil} = ${input.coveredUntil}::timestamptz
        and ${memoryReviews.status} = 'done'
    `)
    if (finished.rows.length > 0) return { changes: [], skippedLimit: 0 }
    const made: MemoryChange[] = []
    let skippedLimit = 0

    for (const change of input.changes) {
      if (change.action !== 'remove') continue
      const rows = await tx
        .delete(userMemory)
        .where(
          and(eq(userMemory.id, change.id), scoped(userMemory.userId, userId)),
        )
        .returning({ text: userMemory.text })
      if (rows[0] !== undefined) {
        made.push({ action: 'remove', text: rows[0].text })
      }
    }

    for (const change of input.changes) {
      if (change.action !== 'update') continue
      const text = memoryTextSchema.safeParse(change.text)
      if (!text.success) continue
      const [target] = await tx
        .select({ text: userMemory.text })
        .from(userMemory)
        .where(
          and(eq(userMemory.id, change.id), scoped(userMemory.userId, userId)),
        )
      if (target === undefined || target.text === text.data) continue
      const [clash] = await tx
        .select({ id: userMemory.id })
        .from(userMemory)
        .where(
          and(
            scoped(userMemory.userId, userId),
            eq(userMemory.text, text.data),
          ),
        )
      if (clash !== undefined) continue
      await tx
        .update(userMemory)
        .set({ text: text.data })
        .where(
          and(eq(userMemory.id, change.id), scoped(userMemory.userId, userId)),
        )
      made.push({
        action: 'update',
        text: text.data,
        previousText: target.text,
      })
    }

    for (const change of input.changes) {
      if (change.action !== 'add') continue
      const text = memoryTextSchema.safeParse(change.text)
      if (!text.success) continue
      const [existing] = await tx
        .select({ id: userMemory.id })
        .from(userMemory)
        .where(
          and(
            scoped(userMemory.userId, userId),
            eq(userMemory.text, text.data),
          ),
        )
      if (existing !== undefined) continue
      const [held] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(userMemory)
        .where(scoped(userMemory.userId, userId))
      if ((held?.n ?? 0) >= input.limit) {
        skippedLimit += 1
        continue
      }
      let leagueId: string | null = null
      if (change.league !== undefined) {
        const [league] = await tx
          .select({
            id: leagues.id,
            active: leagues.active,
            endsAt: leagues.endsAt,
          })
          .from(leagues)
          .where(
            and(eq(leagues.realm, POE2_REALM), eq(leagues.name, change.league)),
          )
        if (
          league?.active === true &&
          (league.endsAt === null || league.endsAt.getTime() > now.getTime())
        ) {
          leagueId = league.id
        }
      }
      await tx.insert(userMemory).values({
        userId,
        text: text.data,
        leagueId,
        conversationId: input.conversationId,
      })
      made.push({ action: 'add', text: text.data })
    }

    await tx.execute(sql`
      insert into ${memoryReviews}
        (user_id, conversation_id, covered_until, status, changes, reviewed_at)
      select ${conversations.userId}, ${conversations.id},
             ${input.coveredUntil}::timestamptz, 'done',
             ${JSON.stringify(made)}::jsonb, now()
      from ${conversations}
      where ${conversations.id} = ${input.conversationId}
        and ${conversations.userId} = ${userId}
      on conflict (conversation_id, covered_until) do update
        set status = 'done', changes = excluded.changes,
            reviewed_at = now(), updated_at = now()
    `)
    return { changes: made, skippedLimit }
  })
}
