import { eq, sql } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import type { Db } from '../client.ts'
import { conversationSummaries, messages } from '../schema/index.ts'
import { withRollback } from '../testing.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import { findDueConversations, saveConversationSummary } from './summaries.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

type Version = { status?: 'complete' | 'streaming' | 'error' | 'stopped' }

/** Minutes ago, with a microsecond tail so a round trip through a JS Date would lose it. */
const ago = (minutes: number) =>
  sql`now() - make_interval(mins => ${minutes}) + make_interval(secs => 0.000123)`

async function conversation(
  db: Db,
  opts: {
    userId?: string
    ask?: number
    answers?: (Version & { at?: number })[]
  } = {},
) {
  const user =
    opts.userId === undefined ? await addUser(db) : { id: opts.userId }
  const data = createUserData(db, user)
  const made = await data.conversations.create()
  const ask = await data.messages.append({
    conversationId: made.id,
    role: 'user',
    parts: text('hi'),
  })
  const ids: string[] = [ask?.message.id ?? '']
  await db
    .update(messages)
    .set({ createdAt: ago(opts.ask ?? 60) })
    .where(eq(messages.id, ids[0] ?? ''))
  for (const answer of opts.answers ?? [{ status: 'complete', at: 59 }]) {
    const written = await data.messages.append({
      conversationId: made.id,
      parentId: ids[0] ?? '',
      role: 'assistant',
      parts: text('hello'),
      status: answer.status ?? 'complete',
    })
    const id = written?.message.id ?? ''
    await db
      .update(messages)
      .set({ createdAt: ago(answer.at ?? 59) })
      .where(eq(messages.id, id))
    ids.push(id)
  }
  return { id: made.id, userId: user.id, messageIds: ids, data }
}

const due = (db: Db, quiet = 30, limit = 10) =>
  findDueConversations(db, {
    quietBefore: new Date(Date.now() - quiet * 60_000),
    limit,
  })

describe('findDueConversations', () => {
  test('leaves out the conversations it is told to skip, for that newest message only', async () => {
    await withRollback(getDb(), async tx => {
      const c = await conversation(tx)
      const [first] = await due(tx)
      expect(first?.conversationId).toBe(c.id)
      const skip = [{ conversationId: c.id, newestAt: first?.newestAt ?? '' }]
      const quietBefore = new Date(Date.now() - 30 * 60_000)
      expect(
        await findDueConversations(tx, { quietBefore, limit: 10, skip }),
      ).toEqual([])
      expect(
        (
          await findDueConversations(tx, {
            quietBefore,
            limit: 10,
            skip: [
              { conversationId: c.id, newestAt: '2000-01-01 00:00:00+00' },
            ],
          })
        ).map(d => d.conversationId),
      ).toContain(c.id)
    })
  })

  test('finds only quiet conversations with no summary newer than their last message', async () => {
    await withRollback(getDb(), async tx => {
      const quiet = await conversation(tx, { answers: [{ at: 31 }] })
      const recent = await conversation(tx, { answers: [{ at: 29 }] })
      const ids = (await due(tx)).map(c => c.conversationId)
      expect(ids).toContain(quiet.id)
      expect(ids).not.toContain(recent.id)
    })
  })

  test('does not select a conversation whose newest message is exactly at the limit', async () => {
    await withRollback(getDb(), async tx => {
      const c = await conversation(tx, { answers: [{ at: 30 }] })
      const newest = (
        await tx.execute<{ n: string }>(
          sql`select max(created_at)::text as n from messages where conversation_id = ${c.id}`,
        )
      ).rows[0]?.n
      expect(newest).toBeDefined()
      const found = await findDueConversations(tx, {
        quietBefore: new Date(new Date(newest ?? '').getTime()),
        limit: 10,
      })
      expect(found.map(f => f.conversationId)).not.toContain(c.id)
    })
  })

  test('treats a summary stored from a microsecond timestamp as current, and a message one microsecond later as due again', async () => {
    await withRollback(getDb(), async tx => {
      const c = await conversation(tx)
      const [first] = await due(tx)
      expect(first?.conversationId).toBe(c.id)
      expect(
        await saveConversationSummary(tx, {
          conversationId: c.id,
          userId: c.userId,
          summary: 'notes',
          coveredUntil: first?.newestAt ?? '',
        }),
      ).toBe(true)
      expect(await due(tx)).toEqual([])
      await tx.execute(sql`
        insert into messages (user_id, conversation_id, parent_id, role, parts, status, created_at)
        values (${c.userId}, ${c.id}, ${c.messageIds[0]}, 'assistant', '[]'::jsonb, 'complete',
                ${first?.newestAt}::timestamptz + interval '1 microsecond')`)
      expect((await due(tx)).map(d => d.conversationId)).toEqual([c.id])
    })
  })

  test('skips a conversation with an answer streaming and one with only failed or stopped answers', async () => {
    await withRollback(getDb(), async tx => {
      const streaming = await conversation(tx, {
        answers: [
          { status: 'complete', at: 59 },
          { status: 'streaming', at: 58 },
        ],
      })
      const failed = await conversation(tx, {
        answers: [{ status: 'error' }, { status: 'stopped' }],
      })
      const ids = (await due(tx)).map(c => c.conversationId)
      expect(ids).not.toContain(streaming.id)
      expect(ids).not.toContain(failed.id)
    })
  })

  test('takes the newest time of any version, not of the current path', async () => {
    await withRollback(getDb(), async tx => {
      const c = await conversation(tx, {
        answers: [{ at: 50 }, { at: 5 }],
      })
      expect((await due(tx)).map(d => d.conversationId)).not.toContain(c.id)
    })
  })

  test('orders by newest time then id and honours the limit', async () => {
    await withRollback(getDb(), async tx => {
      await conversation(tx, { ask: 71, answers: [{ at: 70 }] })
      const b = await conversation(tx, { ask: 81, answers: [{ at: 80 }] })
      const a = await conversation(tx, { ask: 91, answers: [{ at: 90 }] })
      const found = await due(tx, 30, 2)
      expect(found.map(f => f.conversationId)).toEqual([a.id, b.id])
    })
  })

  test('does not select a conversation with no messages', async () => {
    await withRollback(getDb(), async tx => {
      const user = await addUser(tx)
      const empty = await createUserData(tx, user).conversations.create()
      expect((await due(tx)).map(d => d.conversationId)).not.toContain(empty.id)
    })
  })
})

describe('saveConversationSummary', () => {
  test('moves covered_until forward only', async () => {
    await withRollback(getDb(), async tx => {
      const c = await conversation(tx)
      const save = (summary: string, coveredUntil: string) =>
        saveConversationSummary(tx, {
          conversationId: c.id,
          userId: c.userId,
          summary,
          coveredUntil,
        })
      expect(await save('new', '2026-12-09 10:00:00.000002+00')).toBe(true)
      expect(await save('old', '2026-12-09 10:00:00.000001+00')).toBe(false)
      const [row] = await tx.select().from(conversationSummaries)
      expect(row?.summary).toBe('new')
      expect(await save('newer', '2026-12-09 10:00:00.000003+00')).toBe(true)
      expect(await tx.select().from(conversationSummaries)).toHaveLength(1)
    })
  })

  test('refuses a conversation that belongs to another user', async () => {
    await withRollback(getDb(), async tx => {
      const c = await conversation(tx)
      const other = await addUser(tx)
      expect(
        await saveConversationSummary(tx, {
          conversationId: c.id,
          userId: other.id,
          summary: 'x',
          coveredUntil: '2026-12-09 10:00:00+00',
        }),
      ).toBe(false)
    })
  })
})
