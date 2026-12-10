import {
  blankMemoryInBlock,
  DELETED_MEMORY_TEXT,
  memoryTextSchema,
} from '@poe2/core'
import { z } from 'zod'
import { and, desc, eq, isNotNull, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../client.ts'
import {
  conversations,
  leagues,
  memoryReviews,
  messageReports,
  userMemory,
} from '../schema/index.ts'
import { conversationOf } from './read-path.ts'
import { scoped } from './scope.ts'

/** A user's list is full. The message names the limit. */
export class MemoryLimitError extends Error {
  override name = 'MemoryLimitError'
  readonly limit: number
  constructor(limit: number) {
    super(
      `The memory list is full (${String(limit)} entries). Delete entries on the Memory page to make room.`,
    )
    this.limit = limit
  }
}

/**
 * The advisory-lock key of one user's memory list. Whoever changes the list
 * count (a save, the automatic pass) takes it first inside its transaction.
 */
export function memoryLockKey(userId: string): SQL {
  return sql`hashtext(${`user_memory:${userId}`})`
}

export async function lockMemory(tx: Db, userId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${memoryLockKey(userId)})`)
}

export type MemoryRow = {
  id: string
  text: string
  conversationId: string | null
  leagueId: string | null
  /** The tied league's name, or null for a general entry. */
  league: string | null
  /** The tied league is inactive or past its end. */
  leagueEnded: boolean
  createdAt: Date
}

export type AddMemoryInput = {
  text: string
  conversationId?: string | undefined
  leagueId?: string | undefined
  /** The most entries the list may hold. */
  limit: number
}

export type AddMemoryResult = { entry: MemoryRow; alreadySaved: boolean }

const selection = (now: Date) => ({
  id: userMemory.id,
  text: userMemory.text,
  conversationId: userMemory.conversationId,
  leagueId: userMemory.leagueId,
  league: leagues.name,
  leagueEnded: sql<boolean>`(${leagues.id} is not null and (${leagues.active} = false or (${leagues.endsAt} is not null and ${leagues.endsAt} <= ${now.toISOString()}::timestamptz)))`,
  createdAt: userMemory.createdAt,
})

/** The user's memory list; every query carries the user's id. */
export function createMemoryRepository(db: Db, userId: string) {
  async function byId(tx: Db, id: string, now: Date) {
    const [row] = await tx
      .select(selection(now))
      .from(userMemory)
      .leftJoin(leagues, eq(leagues.id, userMemory.leagueId))
      .where(and(eq(userMemory.id, id), scoped(userMemory.userId, userId)))
    return row
  }

  async function list(now: Date = new Date()): Promise<MemoryRow[]> {
    return db
      .select(selection(now))
      .from(userMemory)
      .leftJoin(leagues, eq(leagues.id, userMemory.leagueId))
      .where(scoped(userMemory.userId, userId))
      .orderBy(desc(userMemory.createdAt), desc(userMemory.id))
  }

  return {
    /** All entries, newest first (ties by id, descending), each with whether its league has ended. */
    list,

    /**
     * The entries a new chat may load: general ones, and those of a league
     * that is active and has not ended at `now` (one that has not started
     * yet counts as running). Same order as `list`.
     */
    async listLoadable(now: Date = new Date()): Promise<MemoryRow[]> {
      return (await list(now)).filter(row => !row.leagueEnded)
    },

    async count(): Promise<number> {
      const [row] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(userMemory)
        .where(scoped(userMemory.userId, userId))
      return row?.n ?? 0
    },

    /**
     * Stores a memory under the user's lock. A text already saved (after
     * normalising) returns the existing row and uses no slot; a full list
     * throws `MemoryLimitError`. The text must pass `memoryTextSchema`.
     */
    async add(input: AddMemoryInput): Promise<AddMemoryResult> {
      const text = memoryTextSchema.parse(input.text)
      const now = new Date()
      return db.transaction(async tx => {
        await lockMemory(tx, userId)
        const [existing] = await tx
          .select({ id: userMemory.id })
          .from(userMemory)
          .where(
            and(scoped(userMemory.userId, userId), eq(userMemory.text, text)),
          )
        if (existing !== undefined) {
          const entry = await byId(tx, existing.id, now)
          if (entry === undefined) throw new Error('the entry vanished')
          return { entry, alreadySaved: true }
        }
        const [held] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(userMemory)
          .where(scoped(userMemory.userId, userId))
        if ((held?.n ?? 0) >= input.limit) {
          throw new MemoryLimitError(input.limit)
        }
        const conversationId =
          input.conversationId !== undefined &&
          (await conversationOf(tx, userId, input.conversationId))
            ? input.conversationId
            : null
        const [inserted] = await tx
          .insert(userMemory)
          .values({
            userId,
            text,
            conversationId,
            leagueId: input.leagueId ?? null,
          })
          .returning({ id: userMemory.id })
        const entry =
          inserted === undefined ? undefined : await byId(tx, inserted.id, now)
        if (entry === undefined) throw new Error('the insert returned no row')
        return { entry, alreadySaved: false }
      })
    },

    /** Deletes an entry of this user; another user's or an unknown id answers false. */
    async remove(id: string): Promise<boolean> {
      if (!z.uuid().safeParse(id).success) return false
      return db.transaction(async tx => {
        await lockMemory(tx, userId)
        const rows = await tx
          .delete(userMemory)
          .where(and(eq(userMemory.id, id), scoped(userMemory.userId, userId)))
          .returning({ text: userMemory.text })
        const removed = rows[0]
        if (removed === undefined) return false
        await blankInReviews(tx, userId, removed.text)
        await blankInSessionBlocks(tx, userId, removed.text)
        await blankInReports(tx, userId, removed.text)
        return true
      })
    },
  }
}

export type MemoryRepository = ReturnType<typeof createMemoryRepository>

const DELETED_TEXT = DELETED_MEMORY_TEXT

/**
 * Replaces the deleted entry's text with `[deleted]` in the copies of it that
 * exist: the `text` and `previousText` of the user's review changes. Other
 * changes and other users' rows stay. Summaries are left.
 */
async function blankInReviews(
  tx: Db,
  userId: string,
  text: string,
): Promise<void> {
  const rows = await tx
    .select({ id: memoryReviews.id, changes: memoryReviews.changes })
    .from(memoryReviews)
    .where(scoped(memoryReviews.userId, userId))
  for (const row of rows) {
    const touched = row.changes.some(
      change =>
        change.text === text ||
        (change.action === 'update' && change.previousText === text),
    )
    const changes = row.changes.map(change => {
      const next = { ...change }
      if (next.text === text) next.text = DELETED_TEXT
      if (next.action === 'update' && next.previousText === text) {
        next.previousText = DELETED_TEXT
      }
      return next
    })
    if (touched) {
      await tx
        .update(memoryReviews)
        .set({ changes })
        .where(eq(memoryReviews.id, row.id))
    }
  }
}

/** Blanks the deleted text in the stored session blocks of the user's conversations. */
async function blankInSessionBlocks(
  tx: Db,
  userId: string,
  text: string,
): Promise<void> {
  const rows = await tx
    .select({
      id: conversations.id,
      sessionContext: conversations.sessionContext,
    })
    .from(conversations)
    .where(
      and(
        scoped(conversations.userId, userId),
        isNotNull(conversations.sessionContext),
      ),
    )
  for (const row of rows) {
    const value = row.sessionContext
    if (typeof value !== 'object' || value === null) continue
    const block = (value as { text?: unknown }).text
    if (typeof block !== 'string') continue
    const blanked = blankMemoryInBlock(block, text)
    if (blanked === block) continue
    await tx
      .update(conversations)
      .set({ sessionContext: { ...value, text: blanked } })
      .where(eq(conversations.id, row.id))
  }
}

/** Blanks the deleted text in the session block copied into the user's report copies. */
async function blankInReports(
  tx: Db,
  userId: string,
  text: string,
): Promise<void> {
  const rows = await tx.execute<{ id: string; block: string }>(sql`
    select id, snapshot->>'sessionBlock' as block
    from ${messageReports}
    where ${scoped(messageReports.userId, userId)}
      and snapshot->>'sessionBlock' is not null
  `)
  for (const row of rows.rows) {
    const blanked = blankMemoryInBlock(row.block, text)
    if (blanked === row.block) continue
    await tx.execute(sql`
      update ${messageReports}
      set snapshot = jsonb_set(snapshot, '{sessionBlock}', to_jsonb(${blanked}::text))
      where id = ${row.id}
    `)
  }
}

/**
 * Called under the memory lock after a block is stored: blanks, in that block,
 * every given text the user's list no longer holds. A memory deleted between
 * building the block and storing it is not in the list any more.
 */
export async function blankDeletedMemories(
  tx: Db,
  userId: string,
  conversationId: string,
  texts: readonly string[],
): Promise<void> {
  if (texts.length === 0) return
  const held = new Set(
    (
      await tx
        .select({ text: userMemory.text })
        .from(userMemory)
        .where(scoped(userMemory.userId, userId))
    ).map(row => row.text),
  )
  const gone = texts.filter(text => !held.has(text))
  if (gone.length === 0) return
  const [row] = await tx
    .select({ sessionContext: conversations.sessionContext })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, conversationId),
        scoped(conversations.userId, userId),
      ),
    )
  const value = row?.sessionContext
  if (typeof value !== 'object' || value === null) return
  const block = (value as { text?: unknown }).text
  if (typeof block !== 'string') return
  let blanked = block
  for (const text of gone) blanked = blankMemoryInBlock(blanked, text)
  if (blanked === block) return
  await tx
    .update(conversations)
    .set({ sessionContext: { ...value, text: blanked } })
    .where(eq(conversations.id, conversationId))
}
