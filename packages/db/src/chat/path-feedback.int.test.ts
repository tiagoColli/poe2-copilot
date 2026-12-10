import { describe, expect, test } from 'vitest'
import { conversations, messages } from '../schema/index.ts'
import { eq } from 'drizzle-orm'
import { addUser, text, useScratchDb } from './int-support.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

async function setup() {
  const db = getDb()
  const user = await addUser(db)
  const data = createUserData(db, user)
  const conversation = await data.conversations.create()
  const ask = async (parentId: string | undefined, value: string) =>
    (
      await data.messages.append({
        conversationId: conversation.id,
        role: 'user',
        parts: text(value),
        ...(parentId === undefined ? {} : { parentId }),
      })
    )?.message.id ?? ''
  const answer = async (parentId: string, value: string) =>
    (
      await data.messages.append({
        conversationId: conversation.id,
        role: 'assistant',
        parts: text(value),
        parentId,
      })
    )?.message.id ?? ''
  return { db, user, data, conversation, ask, answer }
}

describe('messages.pathTo', () => {
  test('reads from the root to the message, on the branch the message is on', async () => {
    const { data, conversation, ask, answer } = await setup()
    const q1 = await ask(undefined, 'first')
    const a1 = await answer(q1, 'old answer')
    const q2 = await ask(a1, 'second')
    const a2 = await answer(q2, 'newer answer')
    expect((await data.messages.pathTo(a2)).messages.map(m => m.id)).toEqual([
      q1,
      a1,
      q2,
      a2,
    ])
    const sibling = await data.messages.addSibling({
      siblingOf: a1,
      parts: text('regenerated'),
    })
    expect(
      (await data.messages.readPath(conversation.id)).messages.at(-1)?.id,
    ).toBe(sibling?.message.id)
    expect((await data.messages.pathTo(a1)).messages.map(m => m.id)).toEqual([
      q1,
      a1,
    ])
  })

  test('the root message is its own path', async () => {
    const { data, ask } = await setup()
    const q1 = await ask(undefined, 'first')
    expect((await data.messages.pathTo(q1)).messages.map(m => m.id)).toEqual([
      q1,
    ])
  })

  test("another user's message and an unknown id give an empty path", async () => {
    const { data, ask, db } = await setup()
    const q1 = await ask(undefined, 'first')
    const other = createUserData(db, await addUser(db))
    expect(await other.messages.pathTo(q1)).toEqual({
      messages: [],
      problems: [],
    })
    expect(
      await data.messages.pathTo('0195f8a0-0000-7000-8000-00000000ffff'),
    ).toEqual({ messages: [], problems: [] })
  })

  test('a path message with invalid parts goes to problems', async () => {
    const { db, data, ask, answer } = await setup()
    const q1 = await ask(undefined, 'first')
    const a1 = await answer(q1, 'answer')
    await db
      .update(messages)
      .set({ parts: [{ type: 'mystery' }] })
      .where(eq(messages.id, q1))
    const read = await data.messages.pathTo(a1)
    expect(read.messages.map(m => m.id)).toEqual([a1])
    expect(read.problems.map(p => p.messageId)).toEqual([q1])
  })
})

describe('messages.head', () => {
  test('gives the place and state without reading the parts, even when they are invalid', async () => {
    const { db, data, conversation, ask, answer } = await setup()
    const q1 = await ask(undefined, 'first')
    const a1 = await answer(q1, 'answer')
    await db
      .update(messages)
      .set({ parts: [{ type: 'mystery' }] })
      .where(eq(messages.id, a1))
    expect(await data.messages.head(a1)).toEqual({
      id: a1,
      conversationId: conversation.id,
      role: 'assistant',
      status: 'complete',
    })
  })
})

describe('feedback', () => {
  test('a user can change a rating and remove it', async () => {
    const { data, conversation, ask, answer } = await setup()
    const a1 = await answer(await ask(undefined, 'q'), 'a')
    await data.feedback.set(a1, 'up')
    await data.feedback.set(a1, 'down')
    expect(await data.feedback.listForConversation(conversation.id)).toEqual([
      { messageId: a1, rating: 'down' },
    ])
    expect(await data.feedback.clear(a1)).toBe(true)
    expect(await data.feedback.listForConversation(conversation.id)).toEqual([])
    expect(await data.feedback.clear(a1)).toBe(false)
  })

  test("lists one conversation's ratings only, and never another user's", async () => {
    const { db, data, conversation, ask, answer } = await setup()
    const a1 = await answer(await ask(undefined, 'q'), 'a')
    await data.feedback.set(a1, 'up')
    const other = await data.conversations.create()
    const o1 = (
      await data.messages.append({
        conversationId: other.id,
        role: 'assistant',
        parts: text('elsewhere'),
      })
    )?.message.id
    await data.feedback.set(o1 ?? '', 'down')
    expect(await data.feedback.listForConversation(conversation.id)).toEqual([
      { messageId: a1, rating: 'up' },
    ])
    const stranger = createUserData(db, await addUser(db))
    expect(
      await stranger.feedback.listForConversation(conversation.id),
    ).toEqual([])
    expect(
      await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.id, other.id)),
    ).toHaveLength(1)
  })
})
