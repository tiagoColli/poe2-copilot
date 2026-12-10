import { eq } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import { conversations, pastedItems, users } from '../schema/index.ts'
import { addUser, useScratchDb } from './int-support.ts'
import { sampleItem } from './test-support.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

async function userWithConversation() {
  const db = getDb()
  const user = await addUser(db)
  const data = createUserData(db, user)
  const conversation = await data.conversations.create({ title: 'items' })
  return { db, user, data, conversationId: conversation.id }
}

describe('pasted items in the user layer', () => {
  test('stores the original text and the parsed item, and answers ids in order', async () => {
    const { data, conversationId } = await userWithConversation()
    const one = sampleItem()
    const two = { ...sampleItem(), originalText: `${one.originalText}\n` }
    const ids = await data.pastedItems.insertMany(conversationId, [one, two])
    expect(ids).toHaveLength(2)
    const stored = await data.pastedItems.get(ids[0] ?? '')
    expect(stored?.originalText).toBe(one.originalText)
    expect(stored?.parsed.name).toBe('Doom Loop')
    expect((await data.pastedItems.get(ids[1] ?? ''))?.originalText).toBe(
      two.originalText,
    )
  })

  test('refuses another user id, an unknown id and a malformed id the same way', async () => {
    const a = await userWithConversation()
    const b = await userWithConversation()
    const [id = ''] = await a.data.pastedItems.insertMany(a.conversationId, [
      sampleItem(),
    ])
    expect(await b.data.pastedItems.get(id)).toBeUndefined()
    expect(
      await a.data.pastedItems.get('0190a1b2-0000-7000-8000-00000000ffff'),
    ).toBeUndefined()
    expect(await a.data.pastedItems.get('not-a-uuid')).toBeUndefined()
  })

  test("refuses to store into another user's conversation", async () => {
    const a = await userWithConversation()
    const b = await userWithConversation()
    await expect(
      b.data.pastedItems.insertMany(a.conversationId, [sampleItem()]),
    ).rejects.toThrow()
  })

  test('an empty list stores nothing', async () => {
    const { data, conversationId } = await userWithConversation()
    expect(await data.pastedItems.insertMany(conversationId, [])).toEqual([])
  })

  test('deleting the conversation or the user removes the rows', async () => {
    const a = await userWithConversation()
    await a.data.pastedItems.insertMany(a.conversationId, [sampleItem()])
    await a.db
      .delete(conversations)
      .where(eq(conversations.id, a.conversationId))
    expect(
      await a.db
        .select()
        .from(pastedItems)
        .where(eq(pastedItems.userId, a.user.id)),
    ).toHaveLength(0)

    const b = await userWithConversation()
    await b.data.pastedItems.insertMany(b.conversationId, [sampleItem()])
    await b.db.delete(users).where(eq(users.id, b.user.id))
    expect(
      await b.db
        .select()
        .from(pastedItems)
        .where(eq(pastedItems.userId, b.user.id)),
    ).toHaveLength(0)
  })
})
