import { eq } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import type { Db } from '../client.ts'
import {
  conversations,
  messageFeedback,
  memoryReviews,
  messageReports,
  messages,
  modelCalls,
  pastedItems,
  toolCalls,
  userMemory,
} from '../schema/index.ts'
import { first, sampleItem } from './test-support.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

type Ids = {
  userId: string
  conversationId: string
  messageId: string
  toolCallRowId: string
  modelCallId: string
  pastedItemId: string
  memoryId: string
  reviewId: string
  answerId: string
  reportId: string
}

async function seed(db: Db) {
  const user = await addUser(db)
  const data = createUserData(db, user)
  const conversation = await data.conversations.create({ title: 'private' })
  const made = await data.messages.append({
    conversationId: conversation.id,
    role: 'user',
    parts: text('secret'),
  })
  const messageId = made?.message.id ?? ''
  const call = await data.toolCalls.record({
    conversationId: conversation.id,
    messageId,
    toolCallId: 'c1',
    name: 'ping',
    arguments: {},
  })
  await data.feedback.set(messageId, 'up')
  const answer = await data.messages.append({
    conversationId: conversation.id,
    parentId: messageId,
    role: 'assistant',
    parts: text('an answer'),
  })
  const answerId = answer?.message.id ?? ''
  const reported = await data.reports.create({
    messageId: answerId,
    conversationId: conversation.id,
    comment: 'wrong',
  })
  const [pastedItemId = ''] = await data.pastedItems.insertMany(
    conversation.id,
    [sampleItem()],
  )
  const saved = await data.memory.add({
    text: 'private preference',
    conversationId: conversation.id,
    limit: 20,
  })
  const [review] = await db
    .insert(memoryReviews)
    .values({
      userId: user.id,
      conversationId: conversation.id,
      coveredUntil: new Date(),
      status: 'done',
      changes: [{ action: 'add', text: 'private preference' }],
    })
    .returning({ id: memoryReviews.id })
  const modelCall = first(
    await db
      .insert(modelCalls)
      .values({ userId: user.id, purpose: 'chat', model: 'm', cost: 1 })
      .returning(),
  )
  const ids: Ids = {
    userId: user.id,
    conversationId: conversation.id,
    messageId,
    toolCallRowId: call?.id ?? '',
    modelCallId: modelCall.id,
    pastedItemId,
    memoryId: saved.entry.id,
    reviewId: review?.id ?? '',
    answerId,
    reportId: reported?.report.id ?? '',
  }
  return { user, data, ids }
}

async function snapshot(db: Db, userId: string, conversationId: string) {
  return JSON.stringify([
    await db
      .select()
      .from(conversations)
      .where(eq(conversations.userId, userId)),
    await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId)),
    await db.select().from(toolCalls).where(eq(toolCalls.userId, userId)),
    await db
      .select()
      .from(messageFeedback)
      .where(eq(messageFeedback.userId, userId)),
    await db.select().from(modelCalls).where(eq(modelCalls.userId, userId)),
    await db.select().from(pastedItems).where(eq(pastedItems.userId, userId)),
    await db.select().from(userMemory).where(eq(userMemory.userId, userId)),
    await db
      .select()
      .from(memoryReviews)
      .where(eq(memoryReviews.userId, userId)),
    await db
      .select()
      .from(messageReports)
      .where(eq(messageReports.userId, userId)),
  ])
}

const everything = new Date(0)

/** One case per method: B's ids given to A's layer find nothing and change nothing. */
const cases: Record<
  string,
  (a: ReturnType<typeof createUserData>, b: Ids) => Promise<unknown>
> = {
  // create makes the caller's own row; it takes no id of anyone else's
  'conversations.create': () => Promise.resolve(),
  'conversations.list': async a => {
    expect(await a.conversations.list()).toEqual([])
  },
  'conversations.get': async (a, b) => {
    expect(await a.conversations.get(b.conversationId)).toBeUndefined()
  },
  'conversations.rename': async (a, b) => {
    expect(await a.conversations.rename(b.conversationId, 'x')).toBeUndefined()
  },
  'conversations.setGeneratedTitle': async (a, b) => {
    expect(await a.conversations.setGeneratedTitle(b.conversationId, 'x')).toBe(
      false,
    )
  },
  'conversations.delete': async (a, b) => {
    expect(await a.conversations.delete(b.conversationId)).toBe(false)
  },
  'conversations.view': async (a, b) => {
    expect(await a.conversations.view(b.conversationId)).toBeUndefined()
  },
  'conversations.setSessionContext': async (a, b) => {
    expect(
      await a.conversations.setSessionContext(b.conversationId, { x: 1 }),
    ).toBe(false)
  },
  'summaries.latestExcept': async (a, b) => {
    expect(await a.summaries.latestExcept(b.conversationId)).toBeUndefined()
  },
  'conversations.getCompaction': async (a, b) => {
    expect(
      await a.conversations.getCompaction(b.conversationId),
    ).toBeUndefined()
  },
  'conversations.saveCompaction': async (a, b) => {
    expect(
      await a.conversations.saveCompaction(b.conversationId, {
        summary: 'x',
        boundaryMessageId: b.messageId,
      }),
    ).toBe(false)
  },
  'messages.append': async (a, b) => {
    expect(
      await a.messages.append({
        conversationId: b.conversationId,
        role: 'user',
        parts: text('x'),
      }),
    ).toBeUndefined()
  },
  'messages.addSibling': async (a, b) => {
    expect(
      await a.messages.addSibling({ siblingOf: b.messageId, parts: text('x') }),
    ).toBeUndefined()
  },
  'messages.update': async (a, b) => {
    expect(
      await a.messages.update(b.messageId, { status: 'stopped' }),
    ).toBeUndefined()
  },
  'messages.get': async (a, b) => {
    expect(await a.messages.get(b.messageId)).toBeUndefined()
  },
  'messages.getByClientId': async (a, b) => {
    expect(
      await a.messages.getByClientId(b.conversationId, 'client-1'),
    ).toBeUndefined()
  },
  'messages.hasReply': async (a, b) => {
    expect(await a.messages.hasReply(b.messageId)).toBe(false)
  },
  'messages.readPath': async (a, b) => {
    expect(await a.messages.readPath(b.conversationId)).toEqual({
      messages: [],
      problems: [],
    })
  },
  'messages.pathTo': async (a, b) => {
    expect(await a.messages.pathTo(b.answerId)).toEqual({
      messages: [],
      problems: [],
    })
  },
  'messages.head': async (a, b) => {
    expect(await a.messages.head(b.answerId)).toBeUndefined()
  },
  'messages.countUserMessagesSince': async a => {
    expect(await a.messages.countUserMessagesSince(everything)).toEqual({
      count: 0,
      oldest: null,
    })
  },
  'toolCalls.record': async (a, b) => {
    expect(
      await a.toolCalls.record({
        conversationId: b.conversationId,
        messageId: b.messageId,
        toolCallId: 'c2',
        name: 'ping',
        arguments: {},
      }),
    ).toBeUndefined()
  },
  'toolCalls.update': async (a, b) => {
    expect(
      await a.toolCalls.update(b.toolCallRowId, { status: 'error' }),
    ).toBeUndefined()
  },
  'toolCalls.listFor': async (a, b) => {
    expect(await a.toolCalls.listFor(b.messageId)).toEqual([])
  },
  'feedback.set': async (a, b) => {
    expect(await a.feedback.set(b.messageId, 'down')).toBeUndefined()
  },
  'feedback.clear': async (a, b) => {
    expect(await a.feedback.clear(b.messageId)).toBe(false)
  },
  'feedback.get': async (a, b) => {
    expect(await a.feedback.get(b.messageId)).toBeUndefined()
  },
  'feedback.listForConversation': async (a, b) => {
    expect(await a.feedback.listForConversation(b.conversationId)).toEqual([])
  },
  'reports.create': async (a, b) => {
    expect(
      await a.reports.create({
        messageId: b.answerId,
        conversationId: b.conversationId,
        comment: 'mine now',
      }),
    ).toBeUndefined()
  },
  'reports.listForConversation': async (a, b) => {
    expect(await a.reports.listForConversation(b.conversationId)).toEqual([])
  },
  'pastedItems.insertMany': async (a, b) => {
    await expect(
      a.pastedItems.insertMany(b.conversationId, [sampleItem()]),
    ).rejects.toThrow()
  },
  'pastedItems.get': async (a, b) => {
    expect(await a.pastedItems.get(b.pastedItemId)).toBeUndefined()
  },
  'memory.list': async a => {
    expect(await a.memory.list()).toEqual([])
  },
  'memory.listLoadable': async a => {
    expect(await a.memory.listLoadable()).toEqual([])
  },
  'memoryReviews.untoldChanges': async a => {
    expect(await a.memoryReviews.untoldChanges()).toEqual({
      reviewIds: [],
      changes: [],
      problems: 0,
    })
  },
  'memoryReviews.markTold': async (a, b) => {
    expect(await a.memoryReviews.markTold([b.reviewId])).toBe(0)
  },
  'memory.count': async a => {
    expect(await a.memory.count()).toBe(0)
  },
  'memory.add': async (a, b) => {
    const result = await a.memory.add({
      text: 'mine',
      conversationId: b.conversationId,
      limit: 20,
    })
    expect(result.entry.conversationId).toBeNull()
  },
  'memory.remove': async (a, b) => {
    expect(await a.memory.remove(b.memoryId)).toBe(false)
  },
  'modelCalls.recorder': async (a, b) => {
    const id = await a.modelCalls.recorder.open({
      purpose: 'chat',
      model: 'm',
      userId: b.userId,
      conversationId: b.conversationId,
      messageId: b.messageId,
    })
    await a.modelCalls.recorder.update(b.modelCallId, { cost: 999 })
    const [written] = await getDb()
      .select()
      .from(modelCalls)
      .where(eq(modelCalls.id, id))
    expect(written?.userId).not.toBe(b.userId)
    expect(written?.conversationId).toBeNull()
    expect(written?.messageId).toBeNull()
  },
  'modelCalls.lastChatPromptTokens': async (a, b) => {
    expect(
      await a.modelCalls.lastChatPromptTokens(b.conversationId, {
        pathMessageIds: [b.messageId],
        after: null,
      }),
    ).toBeUndefined()
  },
  'modelCalls.listSince': async a => {
    expect(await a.modelCalls.listSince(everything)).toEqual([])
  },
  'modelCalls.spentSince': async a => {
    expect(await a.modelCalls.spentSince(everything)).toBe(0)
  },
}

describe('one user cannot reach another user rows through any method', () => {
  test('every method has a case', async () => {
    const db = getDb()
    const { data } = await seed(db)
    const methods = Object.entries(data).flatMap(([repo, methods]) =>
      Object.keys(methods).map(name => `${repo}.${name}`),
    )
    const missing = methods.filter(name => !(name in cases))
    expect(missing, `no isolation case for: ${missing.join(', ')}`).toEqual([])
    const stale = Object.keys(cases).filter(name => !methods.includes(name))
    expect(stale).toEqual([])
  })

  test.each(Object.keys(cases))('%s', async name => {
    const db = getDb()
    const b = await seed(db)
    const before = await snapshot(db, b.user.id, b.ids.conversationId)
    const run = cases[name]
    if (run === undefined) throw new Error(`no case ${name}`)
    // A's layer, with B's ids and an empty history of its own
    const lonely = createUserData(db, await addUser(db))
    await run(lonely, b.ids)
    expect(await snapshot(db, b.user.id, b.ids.conversationId)).toBe(before)
  })
})
