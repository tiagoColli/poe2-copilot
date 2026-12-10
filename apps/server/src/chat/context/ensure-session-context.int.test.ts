import { createLogger } from '@poe2/core'
import { dataForSession } from '@poe2/db/chat'
import { sql } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import { addChatUser, useChatDb } from '../test-db.ts'
import { sessionPorts } from '../wire.ts'
import { ensureSessionContext } from './ensure-session-context.ts'

const getDb = useChatDb()
const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

async function setup() {
  const db = getDb()
  const user = await addChatUser(db)
  const data = dataForSession(db, user)
  const ensure = (
    conversationId: string,
    path: { role: string; status?: string }[] = [],
  ) =>
    ensureSessionContext({
      conversationId,
      path,
      chars: 3000,
      ports: sessionPorts(db, user, logger),
      logger,
    })
  return { db, user, data, ensure }
}

async function untoldReview(
  db: ReturnType<typeof getDb>,
  userId: string,
  conversationId: string,
) {
  await db.execute(sql`
    insert into memory_reviews (user_id, conversation_id, covered_until, status, changes, reviewed_at)
    values (${userId}, ${conversationId}, now(), 'done', '[{"action":"add","text":"plays solo"}]'::jsonb, now())
  `)
}

describe('ensureSessionContext over the real data layer', () => {
  test('a new conversation gets its block at the first turn, and the noted changes are told once', async () => {
    const { db, user, data, ensure } = await setup()
    const source = await data.conversations.create()
    await untoldReview(db, user.id, source.id)
    const first = await data.conversations.create()
    const block = await ensure(first.id)
    expect(block?.text).toContain('- added: "plays solo"')
    const second = await data.conversations.create()
    expect((await ensure(second.id))?.text).not.toContain('plays solo')
  })

  test('a second call returns the same stored text although a memory was added', async () => {
    const { data, ensure } = await setup()
    const { id } = await data.conversations.create()
    const first = await ensure(id)
    await data.memory.add({ text: 'prefers melee', limit: 20 })
    expect((await ensure(id))?.text).toBe(first?.text)
  })

  test('a conversation with a complete answer and no block gets none and nothing is written', async () => {
    const { data, ensure } = await setup()
    const { id } = await data.conversations.create()
    expect(
      await ensure(id, [{ role: 'assistant', status: 'complete' }]),
    ).toBeUndefined()
    expect((await data.conversations.get(id))?.sessionContext).toBeNull()
  })

  test('two calls at once store one block', async () => {
    const { data, ensure } = await setup()
    const { id } = await data.conversations.create()
    const [a, b] = await Promise.all([ensure(id), ensure(id)])
    expect(a?.text).toBe(b?.text)
  })

  test("another user's conversation is untouched", async () => {
    const { ensure } = await setup()
    const other = dataForSession(getDb(), await addChatUser(getDb()))
    const theirs = await other.conversations.create()
    expect(await ensure(theirs.id)).toBeUndefined()
    expect(
      (await other.conversations.get(theirs.id))?.sessionContext,
    ).toBeNull()
  })
})
