import { eq, sql } from 'drizzle-orm'
import { describe, expect, test, vi } from 'vitest'
import { conversations, messages } from '../schema/index.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import { MAX_PATH_DEPTH } from './read-path.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

async function setup(logger?: { error: (...args: unknown[]) => void }) {
  const db = getDb()
  const user = await addUser(db)
  const data = createUserData(
    db,
    user,
    logger === undefined ? {} : { logger: logger as never },
  )
  const conversation = await data.conversations.create()
  const add = async (
    role: 'user' | 'assistant',
    label: string,
    parentId?: string,
  ) => {
    const result = await data.messages.append({
      conversationId: conversation.id,
      role,
      parts: text(label),
      ...(parentId === undefined ? {} : { parentId }),
    })
    return result?.message.id ?? ''
  }
  const labels = async () =>
    (await data.messages.readPath(conversation.id)).messages.map(m =>
      m.parts[0]?.type === 'text' ? m.parts[0].text : '',
    )
  return { db, user, data, conversation, add, labels }
}

describe('readPath', () => {
  test('a conversation with no messages has an empty path', async () => {
    const { data, conversation } = await setup()
    expect(await data.messages.readPath(conversation.id)).toEqual({
      messages: [],
      problems: [],
    })
  })

  test('follows the current path only, never a sibling branch', async () => {
    const { data, add, labels } = await setup()
    const u1 = await add('user', 'u1')
    const a1 = await add('assistant', 'a1', u1)
    const u2 = await add('user', 'u2', a1)
    const a2 = await add('assistant', 'a2', u2)
    expect(await labels()).toEqual(['u1', 'a1', 'u2', 'a2'])
    await data.messages.addSibling({ siblingOf: a2, parts: text("a2'") })
    expect(await labels()).toEqual(['u1', 'a1', 'u2', "a2'"])
  })

  test('an edit of a later message and of the root give their own paths', async () => {
    const { data, add, labels } = await setup()
    const u1 = await add('user', 'u1')
    const a1 = await add('assistant', 'a1', u1)
    const u2 = await add('user', 'u2', a1)
    await data.messages.addSibling({ siblingOf: u2, parts: text("u2'") })
    expect(await labels()).toEqual(['u1', 'a1', "u2'"])
    await data.messages.addSibling({ siblingOf: u1, parts: text("u1'") })
    expect(await labels()).toEqual(["u1'"])
  })

  test('with three siblings the path follows the current message, not creation order', async () => {
    const { db, conversation, add, labels } = await setup()
    const u1 = await add('user', 'u1')
    const first = await add('assistant', 'first', u1)
    await add('assistant', 'second', u1)
    await add('assistant', 'third', u1)
    await db
      .update(conversations)
      .set({ currentMessageId: first })
      .where(eq(conversations.id, conversation.id))
    expect(await labels()).toEqual(['u1', 'first'])
  })

  test('another user gets nothing for this conversation', async () => {
    const { db, conversation, add } = await setup()
    await add('user', 'u1')
    const stranger = createUserData(db, await addUser(db))
    expect(await stranger.messages.readPath(conversation.id)).toEqual({
      messages: [],
      problems: [],
    })
  })

  test('a row that no longer validates is left out, listed once, and logged', async () => {
    const error = vi.fn()
    const { db, data, conversation, add } = await setup({ error })
    const u1 = await add('user', 'u1')
    const a1 = await add('assistant', 'a1', u1)
    await add('user', 'u2', a1)
    await db
      .update(messages)
      .set({ parts: [{ type: 'text' }] as never })
      .where(eq(messages.id, a1))
    const read = await data.messages.readPath(conversation.id)
    expect(read.messages).toHaveLength(2)
    expect(read.problems).toHaveLength(1)
    expect(read.problems[0]?.messageId).toBe(a1)
    expect(error).toHaveBeenCalledTimes(1)
  })

  test('a parent cycle ends at the depth cap with a problem', async () => {
    const error = vi.fn()
    const { db, data, conversation, add } = await setup({ error })
    const u1 = await add('user', 'u1')
    const a1 = await add('assistant', 'a1', u1)
    await db.execute(
      sql`update messages set parent_id = ${a1} where id = ${u1}`,
    )
    const read = await data.messages.readPath(conversation.id)
    expect(
      read.problems.some(p => p.reason.includes(String(MAX_PATH_DEPTH))),
    ).toBe(true)
  })
})
