import { eq } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import { conversations } from '../schema/index.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import { saveConversationSummary } from './summaries.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

describe('conversations.setSessionContext', () => {
  test('stores the block once and never changes it', async () => {
    const db = getDb()
    const user = await addUser(db)
    const data = createUserData(db, user)
    const conversation = await data.conversations.create()
    expect(
      await data.conversations.setSessionContext(conversation.id, { n: 1 }),
    ).toBe(true)
    expect(
      await data.conversations.setSessionContext(conversation.id, { n: 2 }),
    ).toBe(false)
    expect(
      (await data.conversations.get(conversation.id))?.sessionContext,
    ).toEqual({ n: 1 })
  })

  test("another user's conversation id writes nothing", async () => {
    const db = getDb()
    const owner = createUserData(db, await addUser(db))
    const other = createUserData(db, await addUser(db))
    const conversation = await owner.conversations.create()
    expect(
      await other.conversations.setSessionContext(conversation.id, { n: 1 }),
    ).toBe(false)
    const [row] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversation.id))
    expect(row?.sessionContext).toBeNull()
  })
})

describe('summaries.latestExcept', () => {
  async function summarised(
    db: ReturnType<typeof getDb>,
    userId: string,
    coveredUntil: string,
    summary: string,
  ) {
    const data = createUserData(db, { id: userId })
    const conversation = await data.conversations.create()
    await data.messages.append({
      conversationId: conversation.id,
      role: 'user',
      parts: text('hi'),
    })
    await saveConversationSummary(db, {
      conversationId: conversation.id,
      userId,
      summary,
      coveredUntil,
    })
    return conversation.id
  }

  test("returns the newest other conversation's summary by covered_until, as text, never the given conversation's or another user's", async () => {
    const db = getDb()
    const user = await addUser(db)
    const stranger = await addUser(db)
    const older = await summarised(
      db,
      user.id,
      '2026-12-08 10:00:00.000001+00',
      'older',
    )
    const newer = await summarised(
      db,
      user.id,
      '2026-12-09 10:00:00.000002+00',
      'newer',
    )
    await summarised(db, stranger.id, '2026-12-09 11:00:00+00', 'theirs')
    const data = createUserData(db, user)
    const latest = await data.summaries.latestExcept(older)
    expect(latest?.summary).toBe('newer')
    expect(latest?.coveredUntil).toMatch(/2026-12-09 10:00:00\.000002/)
    expect((await data.summaries.latestExcept(newer))?.summary).toBe('older')
  })

  test('a newer unsummarised conversation does not hide an older summarised one, and none gives undefined', async () => {
    const db = getDb()
    const user = await addUser(db)
    const data = createUserData(db, user)
    const fresh = await data.conversations.create()
    expect(await data.summaries.latestExcept(fresh.id)).toBeUndefined()
    await summarised(db, user.id, '2026-12-08 10:00:00+00', 'older')
    expect((await data.summaries.latestExcept(fresh.id))?.summary).toBe('older')
  })
})
