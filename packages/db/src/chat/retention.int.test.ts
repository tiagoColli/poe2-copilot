import { eq, sql, TransactionRollbackError } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import type { Db } from '../client.ts'
import {
  conversations,
  conversationSummaries,
  messageFeedback,
  messages,
  modelCalls,
  pastedItems,
  toolCalls,
} from '../schema/index.ts'
import { withRollback } from '../testing.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import { sampleItem } from './test-support.ts'
import {
  CONVERSATION_KEPT_COLUMNS,
  findPurgeableConversations,
  KEPT_CONVERSATION_TABLES,
  PURGE_CLEARED_COLUMNS,
  PURGED_CONVERSATION_TABLES,
  purgeConversations,
} from './retention.ts'
import { saveConversationSummary } from './summaries.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

const DAY = 24 * 60

/** Minutes ago, with a microsecond tail so a round trip through a JS Date would lose it. */
const ago = (minutes: number) =>
  sql`now() - make_interval(mins => ${minutes}) + make_interval(secs => 0.000123)`

type Seed = {
  userId?: string
  /** Age in minutes of each message version; the last one is the newest. */
  ages?: number[]
  status?: 'complete' | 'error'
}

async function conversation(db: Db, opts: Seed = {}) {
  const userId = opts.userId ?? (await addUser(db)).id
  const data = createUserData(db, { id: userId })
  const made = await data.conversations.create()
  const ask = await data.messages.append({
    conversationId: made.id,
    role: 'user',
    parts: text('hi'),
  })
  const askId = ask?.message.id ?? ''
  const ids = [askId]
  for (let n = 0; n < (opts.ages ?? [40 * DAY]).length; n += 1) {
    const written = await data.messages.append({
      conversationId: made.id,
      parentId: askId,
      role: 'assistant',
      parts: text('hello'),
      status: opts.status ?? 'complete',
    })
    ids.push(written?.message.id ?? '')
  }
  const times = [
    Math.max(...(opts.ages ?? [40 * DAY])) + 1,
    ...(opts.ages ?? [40 * DAY]),
  ]
  for (const [index, id] of ids.entries()) {
    await db
      .update(messages)
      .set({ createdAt: ago(times[index] ?? 0) })
      .where(eq(messages.id, id))
  }
  return { id: made.id, userId, messageIds: ids, data }
}

async function seedChildren(
  db: Db,
  c: { id: string; userId: string; messageIds: string[] },
) {
  const answer = c.messageIds[c.messageIds.length - 1] ?? ''
  await db.insert(toolCalls).values({
    userId: c.userId,
    conversationId: c.id,
    messageId: answer,
    toolCallId: 't1',
    name: 'ping',
    arguments: {},
  })
  await db
    .insert(messageFeedback)
    .values({ userId: c.userId, messageId: answer, rating: 'up' })
  await db
    .insert(pastedItems)
    .values({ userId: c.userId, conversationId: c.id, ...sampleItem() })
}

const limits = (at: Date, days = 30, grace = 14) => ({
  before: new Date(at.getTime() - days * DAY * 60_000),
  graceBefore: new Date(at.getTime() - (days + grace) * DAY * 60_000),
})

const candidates = (db: Db, days = 30, grace = 14, at = new Date()) =>
  findPurgeableConversations(db, limits(at, days, grace))

const ids = async (db: Db, days?: number) =>
  (await candidates(db, days)).map(c => c.conversationId)

/** Puts every message of a conversation at one instant, a number of microseconds from `instant`. */
async function pinNewest(
  db: Db,
  conversationId: string,
  instant: Date,
  microseconds: number,
) {
  await db.execute(sql`
    update messages
    set created_at = ${instant.toISOString()}::timestamptz + make_interval(secs => ${microseconds / 1_000_000})
    where conversation_id = ${conversationId}`)
}

describe('findPurgeableConversations', () => {
  test('selects by the newest message of any version, strictly older than the limit', async () => {
    await withRollback(getDb(), async tx => {
      const fresh = await conversation(tx, { ages: [30 * DAY - 60] })
      const old = await conversation(tx, { ages: [30 * DAY + 1] })
      const versions = await conversation(tx, { ages: [40 * DAY, 5 * DAY] })
      const found = await ids(tx)
      expect(found).toContain(old.id)
      expect(found).not.toContain(fresh.id)
      expect(found).not.toContain(versions.id)
      expect(found.filter(id => id === old.id)).toHaveLength(1)
    })
  })

  test('the limit itself is kept and one microsecond older is selected', async () => {
    await withRollback(getDb(), async tx => {
      const at = new Date()
      const { before } = limits(at)
      const edge = await conversation(tx)
      const justOlder = await conversation(tx)
      await pinNewest(tx, edge.id, before, 0)
      await pinNewest(tx, justOlder.id, before, -1)
      const found = (await candidates(tx, 30, 14, at)).map(
        c => c.conversationId,
      )
      expect(found).not.toContain(edge.id)
      expect(found).toContain(justOlder.id)
    })
  })

  test('skips an archived conversation and one with no messages', async () => {
    await withRollback(getDb(), async tx => {
      const archived = await conversation(tx)
      await tx
        .update(conversations)
        .set({ archivedAt: sql`now()` })
        .where(eq(conversations.id, archived.id))
      const user = await addUser(tx)
      const empty = await createUserData(tx, user).conversations.create()
      const found = await ids(tx)
      expect(found).not.toContain(archived.id)
      expect(found).not.toContain(empty.id)
    })
  })

  test('reports whether a summary covers the newest message, with microseconds', async () => {
    await withRollback(getDb(), async tx => {
      const current = await conversation(tx)
      const stale = await conversation(tx)
      const none = await conversation(tx)
      const failed = await conversation(tx, { status: 'error' })
      await tx.execute(sql`
        insert into conversation_summaries (user_id, conversation_id, summary, covered_until)
        select user_id, id, 's', (select max(created_at) from messages m where m.conversation_id = conversations.id)
        from conversations where id = ${current.id}`)
      await tx.execute(sql`
        insert into conversation_summaries (user_id, conversation_id, summary, covered_until)
        select user_id, id, 's', (select max(created_at) from messages m where m.conversation_id = conversations.id) - interval '1 microsecond'
        from conversations where id = ${stale.id}`)
      const byId = new Map(
        (await candidates(tx)).map(c => [c.conversationId, c]),
      )
      expect(byId.get(current.id)?.summaryCurrent).toBe(true)
      expect(byId.get(stale.id)?.summaryCurrent).toBe(false)
      expect(byId.get(none.id)?.summaryCurrent).toBe(false)
      expect(byId.get(none.id)?.eligible).toBe(true)
      expect(byId.get(failed.id)?.eligible).toBe(false)
    })
  })

  test('reports a summary written by the summary job as current', async () => {
    await withRollback(getDb(), async tx => {
      const c = await conversation(tx)
      const newest = (
        await tx.execute<{ n: string }>(
          sql`select max(created_at)::text as n from messages where conversation_id = ${c.id}`,
        )
      ).rows[0]?.n
      await saveConversationSummary(tx, {
        conversationId: c.id,
        userId: c.userId,
        summary: 's',
        coveredUntil: newest ?? '',
      })
      const found = (await candidates(tx)).find(x => x.conversationId === c.id)
      expect(found?.summaryCurrent).toBe(true)
    })
  })

  test('marks a conversation past the grace period', async () => {
    await withRollback(getDb(), async tx => {
      const at = new Date()
      const { graceBefore } = limits(at)
      const past = await conversation(tx)
      const edge = await conversation(tx)
      const inside = await conversation(tx, { ages: [43 * DAY] })
      await pinNewest(tx, past.id, graceBefore, -1)
      await pinNewest(tx, edge.id, graceBefore, 0)
      const byId = new Map(
        (await candidates(tx, 30, 14, at)).map(c => [c.conversationId, c]),
      )
      expect(byId.get(past.id)?.pastGrace).toBe(true)
      expect(byId.get(edge.id)?.pastGrace).toBe(false)
      expect(byId.get(inside.id)?.pastGrace).toBe(false)
    })
  })
})

const before = () => new Date(Date.now() - 30 * DAY * 60_000)

describe('purgeConversations', () => {
  test('deletes the purged tables, clears the columns, archives and keeps the rest', async () => {
    await withRollback(getDb(), async tx => {
      const c = await conversation(tx, { ages: [40 * DAY, 41 * DAY, 42 * DAY] })
      await seedChildren(tx, c)
      await tx.insert(modelCalls).values({
        userId: c.userId,
        conversationId: c.id,
        messageId: c.messageIds[1],
        purpose: 'chat',
        model: 'm',
      })
      await saveConversationSummary(tx, {
        conversationId: c.id,
        userId: c.userId,
        summary: 'kept',
        coveredUntil: new Date().toISOString(),
      })
      await tx
        .update(conversations)
        .set({
          compactionSummary: 'x',
          compactedThroughMessageId: c.messageIds[0],
          compactedAt: sql`now()`,
          sessionContext: { version: 1, text: 'memory text' },
        })
        .where(eq(conversations.id, c.id))
      const result = await purgeConversations(tx, [c.id], { before: before() })
      expect(result.purged).toEqual([c.id])
      expect(result.deleted.messages).toBe(4)
      expect(result.deleted.tool_calls).toBe(1)
      expect(result.deleted.message_feedback).toBe(1)
      expect(result.deleted.pasted_items).toBe(1)
      const row = (
        await tx.select().from(conversations).where(eq(conversations.id, c.id))
      )[0]
      expect(row?.currentMessageId).toBeNull()
      expect(row?.compactionSummary).toBeNull()
      expect(row?.compactedThroughMessageId).toBeNull()
      expect(row?.compactedAt).toBeNull()
      expect(row?.sessionContext).toBeNull()
      expect(row?.archivedAt).not.toBeNull()
      const calls = await tx
        .select()
        .from(modelCalls)
        .where(eq(modelCalls.conversationId, c.id))
      expect(calls).toHaveLength(1)
      expect(calls[0]?.messageId).toBeNull()
      expect(
        await tx
          .select()
          .from(conversationSummaries)
          .where(eq(conversationSummaries.conversationId, c.id)),
      ).toHaveLength(1)
      const again = await purgeConversations(tx, [c.id], { before: before() })
      expect(again.purged).toEqual([])
      expect(Object.values(again.deleted).every(n => n === 0)).toBe(true)
    })
  })

  test('leaves a conversation that is not listed, and an empty list does nothing', async () => {
    await withRollback(getDb(), async tx => {
      const gone = await conversation(tx)
      const kept = await conversation(tx)
      await seedChildren(tx, gone)
      await seedChildren(tx, kept)
      expect(
        (await purgeConversations(tx, [], { before: before() })).purged,
      ).toEqual([])
      await purgeConversations(tx, [gone.id], { before: before() })
      for (const { table, by } of PURGED_CONVERSATION_TABLES) {
        const own = sql.identifier(table)
        const left = await tx.execute<{ n: number }>(
          by === 'conversation_id'
            ? sql`select count(*)::int as n from ${own} where conversation_id = ${kept.id}`
            : sql`select count(*)::int as n from ${own} where message_id in (select id from messages where conversation_id = ${kept.id})`,
        )
        expect(left.rows[0]?.n, table).toBeGreaterThan(0)
      }
      const row = (
        await tx
          .select()
          .from(conversations)
          .where(eq(conversations.id, kept.id))
      )[0]
      expect(row?.archivedAt).toBeNull()
    })
  })

  test('skips a conversation that got a message after it was selected', async () => {
    await withRollback(getDb(), async tx => {
      const c = await conversation(tx)
      const found = await ids(tx)
      expect(found).toContain(c.id)
      await c.data.messages.append({
        conversationId: c.id,
        role: 'user',
        parts: text('back again'),
      })
      const result = await purgeConversations(tx, found, { before: before() })
      expect(result.skipped).toContain(c.id)
      expect(result.purged).not.toContain(c.id)
      const row = (
        await tx.select().from(conversations).where(eq(conversations.id, c.id))
      )[0]
      expect(row?.archivedAt).toBeNull()
    })
  })

  test('changes no other table', async () => {
    const db = getDb()
    await db
      .transaction(async tx => {
        await tx.execute(sql`set transaction isolation level repeatable read`)
        const c = await conversation(tx)
        await seedChildren(tx, c)
        const counts = async () => {
          const tables = (
            await tx.execute<{ name: string }>(
              sql`select table_name as name from information_schema.tables where table_schema = 'public' order by 1`,
            )
          ).rows.map(r => r.name)
          const out: Record<string, number> = {}
          for (const name of tables) {
            out[name] =
              (
                await tx.execute<{ n: number }>(
                  sql`select count(*)::int as n from ${sql.identifier(name)}`,
                )
              ).rows[0]?.n ?? 0
          }
          return out
        }
        const beforeCounts = await counts()
        const result = await purgeConversations(tx, [c.id], {
          before: before(),
        })
        const afterCounts = await counts()
        for (const [name, n] of Object.entries(beforeCounts)) {
          const lost = n - (afterCounts[name] ?? 0)
          expect(lost, name).toBe(result.deleted[name] ?? 0)
        }
        tx.rollback()
      })
      .catch((error: unknown) => {
        if (!(error instanceof TransactionRollbackError)) throw error
      })
  })
})

describe('the lists name every table and column', () => {
  test('user_memory is classified as kept by the retention catalog', () => {
    expect(PURGE_CLEARED_COLUMNS).toContain('session_context')
    expect(KEPT_CONVERSATION_TABLES.map(e => e.table)).toEqual(
      expect.arrayContaining([
        'user_memory',
        'memory_reviews',
        'message_reports',
      ]),
    )
  })

  test('every table that points at a conversation or a message is classified', async () => {
    const result = await getDb().execute<{ table_name: string }>(sql`
      select distinct table_name from information_schema.columns
      where table_schema = 'public'
        and column_name in ('conversation_id', 'message_id')
      union
      select 'conversations'`)
    const known = new Set<string>([
      ...PURGED_CONVERSATION_TABLES.map(e => e.table),
      ...KEPT_CONVERSATION_TABLES.map(e => e.table),
    ])
    for (const row of result.rows) {
      expect(known.has(row.table_name), row.table_name).toBe(true)
    }
  })

  test('every column of conversations is cleared or kept', async () => {
    const result = await getDb().execute<{ column_name: string }>(sql`
      select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'conversations'`)
    const known = new Set<string>([
      ...PURGE_CLEARED_COLUMNS,
      ...CONVERSATION_KEPT_COLUMNS,
    ])
    for (const row of result.rows) {
      expect(known.has(row.column_name), row.column_name).toBe(true)
    }
  })
})
