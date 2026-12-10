import { loadDatabaseConfig } from '@poe2/core'
import { users, type Db } from '@poe2/db'
import { createUserData } from '@poe2/db/chat'
import { createTestDb, withRollback } from '@poe2/db/testing'
import { sql } from 'drizzle-orm'
import { afterAll, describe, expect, test } from 'vitest'
import { defaultPurgeDeps, purgeConversations } from './purge-conversations.ts'
import { testJobContext } from './test-context.ts'

const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

afterAll(async () => {
  await handle.close()
})

const DAY = 24 * 60

/** Minutes ago, with a microsecond tail, so a value that went through a JS Date would no longer match. */
const ago = (minutes: number) =>
  sql`now() - make_interval(mins => ${minutes}) + make_interval(secs => 0.000123)`

async function conversation(tx: Db, days: number, summary = false) {
  const [user] = await tx
    .insert(users)
    .values({ name: 'T', email: `${crypto.randomUUID()}@example.com` })
    .returning()
  const userId = user?.id ?? ''
  const data = createUserData(tx, { id: userId })
  const made = await data.conversations.create()
  const ask = await data.messages.append({
    conversationId: made.id,
    role: 'user',
    parts: [{ type: 'text', text: 'hi' }],
  })
  await data.messages.append({
    conversationId: made.id,
    parentId: ask?.message.id ?? '',
    role: 'assistant',
    parts: [{ type: 'text', text: 'hello' }],
  })
  await tx.execute(
    sql`update messages set created_at = ${ago(days * DAY)} where conversation_id = ${made.id}`,
  )
  if (summary) {
    await tx.execute(sql`
      insert into conversation_summaries (user_id, conversation_id, summary, covered_until)
      select ${userId}, ${made.id}, 'notes', max(created_at) from messages where conversation_id = ${made.id}`)
  }
  return { id: made.id, userId }
}

const state = async (tx: Db, id: string) => ({
  messages: (
    await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from messages where conversation_id = ${id}`,
    )
  ).rows[0]?.n,
  archived: (
    await tx.execute<{ a: boolean }>(
      sql`select archived_at is not null as a from conversations where id = ${id}`,
    )
  ).rows[0]?.a,
})

describe('purge-conversations against the database', () => {
  test('purges old summarised conversations, waits for unsummarised ones until the grace ends, and a second run changes nothing', () =>
    withRollback(db, async tx => {
      const fresh = await conversation(tx, 5, true)
      const summarised = await conversation(tx, 40, true)
      const waiting = await conversation(tx, 40)
      const late = await conversation(tx, 50)
      const ctx = testJobContext({ db: tx })

      await purgeConversations(ctx, defaultPurgeDeps(tx))
      expect(await state(tx, fresh.id)).toEqual({
        messages: 2,
        archived: false,
      })
      expect(await state(tx, summarised.id)).toEqual({
        messages: 0,
        archived: true,
      })
      expect(await state(tx, waiting.id)).toEqual({
        messages: 2,
        archived: false,
      })
      expect(await state(tx, late.id)).toEqual({ messages: 0, archived: true })

      const again = await purgeConversations(ctx, defaultPurgeDeps(tx))
      expect(again.deleted).toBe(0)
      expect(await state(tx, waiting.id)).toEqual({
        messages: 2,
        archived: false,
      })
    }))

  test('an archived conversation reads as archived with its summary and an empty path', () =>
    withRollback(db, async tx => {
      const old = await conversation(tx, 40, true)
      await purgeConversations(testJobContext({ db: tx }), defaultPurgeDeps(tx))
      const view = await createUserData(tx, {
        id: old.userId,
      }).conversations.view(old.id)
      expect(view).toMatchObject({ archived: true, summary: 'notes', path: [] })
    }))
})
