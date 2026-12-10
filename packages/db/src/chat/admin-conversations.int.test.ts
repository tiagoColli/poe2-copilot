import { eq, sql } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import {
  conversations,
  conversationSummaries,
  messages,
  modelCalls,
  users,
} from '../schema/index.ts'
import { createAdminData } from './admin.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

async function admin() {
  const db = getDb()
  return { db, data: createAdminData(db, await addUser(db, 'admin')) }
}

async function chatOf(userId?: string) {
  const db = getDb()
  const user = userId === undefined ? await addUser(db) : { id: userId }
  const data = createUserData(db, user)
  const conversation = await data.conversations.create({ title: 'c' })
  return { db, user, data, conversation }
}

describe('admin conversation list', () => {
  test('lists conversations across users, newest activity first, and filters by user', async () => {
    const { data } = await admin()
    const a = await chatOf()
    const b = await chatOf()
    await a.db
      .update(conversations)
      .set({ updatedAt: new Date('2030-01-02T00:00:00Z') })
      .where(eq(conversations.id, a.conversation.id))
    await b.db
      .update(conversations)
      .set({ updatedAt: new Date('2030-01-01T00:00:00Z') })
      .where(eq(conversations.id, b.conversation.id))
    const all = await data.pageConversations({ limit: 100 })
    const ids = all.items.map(item => item.id)
    expect(ids.indexOf(a.conversation.id)).toBeLessThan(
      ids.indexOf(b.conversation.id),
    )
    expect(
      all.items.find(i => i.id === a.conversation.id)?.userEmail,
    ).toContain('@')
    const only = await data.pageConversations({ userId: b.user.id })
    expect(only.items.map(i => i.id)).toEqual([b.conversation.id])
  })

  test('three conversations with the same time page by id with none repeated or skipped', async () => {
    const { data } = await admin()
    const owner = await chatOf()
    const second = await chatOf(owner.user.id)
    const third = await chatOf(owner.user.id)
    const tied = sql`'2031-05-05 05:05:05.123456+00'::timestamptz`
    for (const c of [owner, second, third]) {
      await owner.db
        .update(conversations)
        .set({ updatedAt: tied })
        .where(eq(conversations.id, c.conversation.id))
    }
    const page1 = await data.pageConversations({
      userId: owner.user.id,
      limit: 2,
    })
    expect(page1.items).toHaveLength(2)
    expect(page1.next).not.toBeNull()
    const page2 = await data.pageConversations({
      userId: owner.user.id,
      limit: 2,
      ...(page1.next && { after: page1.next }),
    })
    expect(page2.next).toBeNull()
    const seen = [...page1.items, ...page2.items].map(i => i.id)
    expect(new Set(seen).size).toBe(3)
    expect([...seen].sort().reverse()).toEqual(seen)
  })

  test('an empty list has no next page, and a bad cursor time is refused before SQL', async () => {
    const { data } = await admin()
    const lonely = await addUser(getDb())
    expect(await data.pageConversations({ userId: lonely.id })).toEqual({
      items: [],
      next: null,
    })
    await expect(
      data.pageConversations({
        after: { at: "x'; --", id: crypto.randomUUID() },
      }),
    ).rejects.toThrow(RangeError)
  })

  test('cost sums the calls and counts the ones with no cost yet', async () => {
    const { data } = await admin()
    const c = await chatOf()
    await c.db.insert(modelCalls).values([
      {
        userId: c.user.id,
        conversationId: c.conversation.id,
        purpose: 'chat',
        model: 'm',
        cost: 0.5,
      },
      {
        userId: c.user.id,
        conversationId: c.conversation.id,
        purpose: 'chat',
        model: 'm',
        cost: null,
      },
    ])
    const page = await data.pageConversations({ userId: c.user.id })
    expect(page.items[0]).toMatchObject({ cost: 0.5, pendingCosts: 1 })
  })

  test('a member handle is refused', () => {
    const db = getDb()
    expect(() => createAdminData(db, { id: 'x', role: 'member' })).toThrow()
  })
})

describe('admin conversation detail', () => {
  test('lists the path, model calls and tool calls in stored order with cost totals that skip null costs', async () => {
    const { data } = await admin()
    const c = await chatOf()
    const q = await c.data.messages.append({
      conversationId: c.conversation.id,
      role: 'user',
      parts: text('hi'),
    })
    const a = await c.data.messages.append({
      conversationId: c.conversation.id,
      parentId: q?.message.id ?? '',
      role: 'assistant',
      parts: text('hello'),
    })
    const answerId = a?.message.id ?? ''
    for (const name of ['first', 'second', 'third']) {
      await c.data.toolCalls.record({
        conversationId: c.conversation.id,
        messageId: answerId,
        toolCallId: name,
        name,
        arguments: { n: name },
        result: { ok: true },
        status: 'ok',
        durationMs: 5,
      })
    }
    await c.db.insert(modelCalls).values([
      {
        userId: c.user.id,
        conversationId: c.conversation.id,
        messageId: answerId,
        purpose: 'chat',
        model: 'm',
        cost: 0.25,
        inputTokens: 900,
      },
      {
        userId: c.user.id,
        conversationId: c.conversation.id,
        messageId: answerId,
        purpose: 'chat',
        model: 'm',
        cost: null,
      },
      {
        userId: c.user.id,
        conversationId: c.conversation.id,
        purpose: 'title',
        model: 'm',
        cost: 0.01,
      },
    ])
    await c.data.messages.addSibling({
      siblingOf: answerId,
      parts: text('other version'),
    })
    const detail = await data.conversationDetail(c.conversation.id)
    expect(detail?.path.map(m => m.role)).toEqual(['user', 'assistant'])
    expect(detail?.toolCalls.map(t => t.name)).toEqual([
      'first',
      'second',
      'third',
    ])
    expect(detail?.modelCalls).toHaveLength(3)
    expect(
      detail?.modelCalls.filter(call => call.messageId === null),
    ).toHaveLength(1)
    expect(detail?.cost).toEqual({ total: 0.26, pending: 1 })
    expect(detail?.otherVersions).toBe(1)
    expect(detail?.user?.email).toContain('@')
  })

  test('an archived conversation has its title, summary and cost and no messages', async () => {
    const { data } = await admin()
    const c = await chatOf()
    await c.data.messages.append({
      conversationId: c.conversation.id,
      role: 'user',
      parts: text('old'),
    })
    await c.db.insert(modelCalls).values({
      userId: c.user.id,
      conversationId: c.conversation.id,
      purpose: 'chat',
      model: 'm',
      cost: 0.1,
    })
    await c.db.insert(conversationSummaries).values({
      userId: c.user.id,
      conversationId: c.conversation.id,
      summary: 'was about boots',
      coveredUntil: new Date(),
    })
    await c.db
      .delete(messages)
      .where(eq(messages.conversationId, c.conversation.id))
    await c.db
      .update(conversations)
      .set({ archivedAt: new Date(), currentMessageId: null })
      .where(eq(conversations.id, c.conversation.id))
    const detail = await data.conversationDetail(c.conversation.id)
    expect(detail?.conversation.title).toBe('c')
    expect(detail?.summary).toBe('was about boots')
    expect(detail?.path).toEqual([])
    expect(detail?.cost.total).toBeCloseTo(0.1)
  })

  test('an unknown id and a deleted user conversation are not found', async () => {
    const { data } = await admin()
    expect(await data.conversationDetail(crypto.randomUUID())).toBeUndefined()
    const gone = await chatOf()
    expect(await data.conversationDetail(gone.conversation.id)).toBeDefined()
    await gone.db.delete(users).where(eq(users.id, gone.user.id))
    expect(await data.conversationDetail(gone.conversation.id)).toBeUndefined()
  })
})
