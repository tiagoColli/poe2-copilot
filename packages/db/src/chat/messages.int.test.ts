import { sql } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import { StoredPartsError } from './parts.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import { createUserData } from './user-data.ts'
import { conversations, messages } from '../schema/index.ts'
import { eq } from 'drizzle-orm'
import { withRollback } from '../testing.ts'

const getDb = useScratchDb()

async function setup() {
  const db = getDb()
  const user = await addUser(db)
  const data = createUserData(db, user)
  const conversation = await data.conversations.create()
  return { db, user, data, conversation }
}

async function pointer(
  db: ReturnType<typeof getDb>,
  conversationId: string,
): Promise<string | null | undefined> {
  const [row] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, conversationId))
  return row?.currentMessageId
}

describe('append', () => {
  test('stores validated parts, moves the pointer and drops reasoning', async () => {
    const { db, data, conversation } = await setup()
    const result = await data.messages.append({
      conversationId: conversation.id,
      role: 'assistant',
      parts: [{ type: 'reasoning', text: 'x' }, ...text('answer')],
    })
    expect(result?.created).toBe(true)
    expect(result?.message.parts).toEqual(text('answer'))
    expect(await pointer(db, conversation.id)).toBe(result?.message.id)
  })

  test('a repeated clientId returns the first row and leaves the pointer', async () => {
    const { db, data, conversation } = await setup()
    const first = await data.messages.append({
      conversationId: conversation.id,
      role: 'user',
      parts: text('a'),
      clientId: 'c1',
    })
    await data.messages.append({
      conversationId: conversation.id,
      role: 'user',
      parts: text('b'),
    })
    const pointerBefore = await pointer(db, conversation.id)
    const again = await data.messages.append({
      conversationId: conversation.id,
      role: 'user',
      parts: text('a'),
      clientId: 'c1',
    })
    expect(again?.created).toBe(false)
    expect(again?.message.id).toBe(first?.message.id)
    expect(await pointer(db, conversation.id)).toBe(pointerBefore)
  })

  test('two parallel appends with one clientId give one row and one created', async () => {
    const { data, conversation } = await setup()
    const input = {
      conversationId: conversation.id,
      role: 'user' as const,
      parts: text('a'),
      clientId: 'same',
    }
    const results = await Promise.all([
      data.messages.append(input),
      data.messages.append(input),
    ])
    expect(results.filter(r => r?.created).length).toBe(1)
    expect(new Set(results.map(r => r?.message.id)).size).toBe(1)
  })

  test('two messages with no clientId are two rows', async () => {
    const { data, conversation } = await setup()
    const input = {
      conversationId: conversation.id,
      role: 'user' as const,
      parts: text('a'),
    }
    const [x, y] = [
      await data.messages.append(input),
      await data.messages.append(input),
    ]
    expect(x?.message.id).not.toBe(y?.message.id)
  })

  test('invalid parts throw and write nothing', async () => {
    const { db, data, conversation } = await setup()
    await expect(
      data.messages.append({
        conversationId: conversation.id,
        role: 'user',
        parts: [{ type: 'text' }],
      }),
    ).rejects.toThrow(StoredPartsError)
    const rows = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversation.id))
    expect(rows).toHaveLength(0)
  })

  test('a parent of another user or of another conversation is refused', async () => {
    const { db, data, conversation } = await setup()
    const other = await addUser(db)
    const theirs = createUserData(db, other)
    const theirConversation = await theirs.conversations.create()
    const theirMessage = await theirs.messages.append({
      conversationId: theirConversation.id,
      role: 'user',
      parts: text('x'),
    })
    const mineElsewhere = await data.conversations.create()
    const elsewhere = await data.messages.append({
      conversationId: mineElsewhere.id,
      role: 'user',
      parts: text('y'),
    })
    for (const parentId of [theirMessage?.message.id, elsewhere?.message.id]) {
      expect(
        await data.messages.append({
          conversationId: conversation.id,
          role: 'assistant',
          parts: text('z'),
          ...(parentId === undefined ? {} : { parentId }),
        }),
      ).toBeUndefined()
    }
    const rows = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversation.id))
    expect(rows).toHaveLength(0)
  })

  test('the insert and the pointer move are one transaction', async () => {
    const { db, data, conversation } = await setup()
    await db.execute(sql`
      create function fail_pointer() returns trigger as $$
      begin raise exception 'no pointer'; end $$ language plpgsql`)
    await db.execute(sql`
      create trigger fail_pointer before update on conversations
      for each row execute function fail_pointer()`)
    try {
      await expect(
        data.messages.append({
          conversationId: conversation.id,
          role: 'user',
          parts: text('a'),
        }),
      ).rejects.toThrow()
      const rows = await db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, conversation.id))
      expect(rows).toHaveLength(0)
    } finally {
      await db.execute(sql`drop trigger fail_pointer on conversations`)
      await db.execute(sql`drop function fail_pointer()`)
    }
  })

  test('append, addSibling and update bump updated_at', async () => {
    const { db, data, conversation } = await setup()
    const read = async () => {
      const [row] = await db
        .select()
        .from(conversations)
        .where(eq(conversations.id, conversation.id))
      return row?.updatedAt.getTime() ?? 0
    }
    let last = await read()
    const first = await data.messages.append({
      conversationId: conversation.id,
      role: 'user',
      parts: text('a'),
    })
    let now = await read()
    expect(now).toBeGreaterThan(last)
    last = now
    await data.messages.addSibling({
      siblingOf: first?.message.id ?? '',
      parts: text('b'),
    })
    now = await read()
    expect(now).toBeGreaterThan(last)
    last = now
    await data.messages.update(first?.message.id ?? '', { status: 'stopped' })
    expect(await read()).toBeGreaterThan(last)
  })
})

describe('addSibling', () => {
  test('an edit of the root and of a later message, and a regenerate, keep the old rows', async () => {
    const { db, data, conversation } = await setup()
    const u1 = await data.messages.append({
      conversationId: conversation.id,
      role: 'user',
      parts: text('u1'),
    })
    const a1 = await data.messages.append({
      conversationId: conversation.id,
      parentId: u1?.message.id ?? '',
      role: 'assistant',
      parts: text('a1'),
    })
    const editedRoot = await data.messages.addSibling({
      siblingOf: u1?.message.id ?? '',
      parts: text('u1 edited'),
    })
    expect(editedRoot?.message.parentId).toBeNull()
    const regenerated = await data.messages.addSibling({
      siblingOf: a1?.message.id ?? '',
      parts: text('a1 again'),
    })
    expect(regenerated?.message.parentId).toBe(u1?.message.id)
    expect(regenerated?.message.role).toBe('assistant')
    expect(await pointer(db, conversation.id)).toBe(regenerated?.message.id)
    const all = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversation.id))
    expect(all).toHaveLength(4)
  })

  test('the same clientId twice gives one row, even in parallel', async () => {
    const { data, conversation } = await setup()
    const u1 = await data.messages.append({
      conversationId: conversation.id,
      role: 'user',
      parts: text('u1'),
    })
    const input = {
      siblingOf: u1?.message.id ?? '',
      parts: text('edit'),
      clientId: 'edit-1',
    }
    const results = await Promise.all([
      data.messages.addSibling(input),
      data.messages.addSibling(input),
    ])
    expect(results.filter(r => r?.created).length).toBe(1)
    expect(new Set(results.map(r => r?.message.id)).size).toBe(1)
  })

  test('two different messages written in parallel are both stored', async () => {
    const { data, conversation } = await setup()
    const results = await Promise.all(
      ['one', 'two'].map(value =>
        data.messages.append({
          conversationId: conversation.id,
          role: 'user',
          parts: text(value),
        }),
      ),
    )
    expect(results.map(r => r?.created)).toEqual([true, true])
  })
})

describe('update and get', () => {
  test('update changes parts, status and model and refuses invalid parts', async () => {
    const { data, conversation } = await setup()
    const made = await data.messages.append({
      conversationId: conversation.id,
      role: 'assistant',
      parts: text('half'),
      status: 'streaming',
    })
    const id = made?.message.id ?? ''
    const updated = await data.messages.update(id, {
      parts: text('whole'),
      status: 'complete',
      model: 'm1',
    })
    expect(updated).toMatchObject({ status: 'complete', model: 'm1' })
    expect(updated?.parts).toEqual(text('whole'))
    await expect(
      data.messages.update(id, { parts: [{ type: 'text' }] }),
    ).rejects.toThrow(StoredPartsError)
    expect((await data.messages.get(id))?.parts).toEqual(text('whole'))
  })

  test('get returns only the user own message', async () => {
    const { db, data, conversation } = await setup()
    const made = await data.messages.append({
      conversationId: conversation.id,
      role: 'user',
      parts: text('a'),
    })
    const stranger = createUserData(db, await addUser(db))
    expect(await stranger.messages.get(made?.message.id ?? '')).toBeUndefined()
    expect(await data.messages.get(made?.message.id ?? '')).toBeDefined()
  })
})

describe('countUserMessagesSince', () => {
  test('counts the user messages since a time and gives the oldest', async () => {
    await withRollback(getDb(), async tx => {
      const data = createUserData(tx, await addUser(tx))
      const conversation = await data.conversations.create()
      await data.messages.append({
        conversationId: conversation.id,
        role: 'user',
        parts: text('a'),
      })
      await data.messages.append({
        conversationId: conversation.id,
        role: 'assistant',
        parts: text('b'),
      })
      const result = await data.messages.countUserMessagesSince(
        new Date(Date.now() - 60_000),
      )
      expect(result.count).toBe(1)
      expect(result.oldest).toBeInstanceOf(Date)
      const none = await data.messages.countUserMessagesSince(
        new Date(Date.now() + 60_000),
      )
      expect(none).toEqual({ count: 0, oldest: null })
    })
  })
})

describe('getByClientId and hasReply', () => {
  test('finds a message by its client id in its own conversation only', async () => {
    const { data, conversation } = await setup()
    const sent = await data.messages.append({
      conversationId: conversation.id,
      role: 'user',
      parts: text('a'),
      clientId: 'c1',
    })
    const other = await data.conversations.create()
    expect((await data.messages.getByClientId(conversation.id, 'c1'))?.id).toBe(
      sent?.message.id,
    )
    expect(await data.messages.getByClientId(other.id, 'c1')).toBeUndefined()
    expect(
      await data.messages.getByClientId(conversation.id, 'nope'),
    ).toBeUndefined()
  })

  test('hasReply is true once any assistant message sits under the message', async () => {
    const { data, conversation } = await setup()
    const sent = await data.messages.append({
      conversationId: conversation.id,
      role: 'user',
      parts: text('a'),
    })
    const id = sent?.message.id ?? ''
    expect(await data.messages.hasReply(id)).toBe(false)
    await data.messages.append({
      conversationId: conversation.id,
      parentId: id,
      role: 'assistant',
      parts: [],
      status: 'interrupted',
    })
    expect(await data.messages.hasReply(id)).toBe(true)
  })
})
