import { eq } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import { createAdminData } from '../admin.ts'
import { messages, modelCalls, toolCalls } from '../schema/index.ts'
import { createSystemData } from '../system.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import { dataForSession } from './session.ts'
import { ForbiddenError } from './scope.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

describe('the admin read path', () => {
  test('an admin reads another user conversation and lists by user', async () => {
    const db = getDb()
    const admin = await addUser(db, 'admin')
    const member = await addUser(db)
    const theirs = createUserData(db, member)
    const conversation = await theirs.conversations.create({ title: 't' })
    await theirs.messages.append({
      conversationId: conversation.id,
      role: 'user',
      parts: text('hello'),
    })
    const adminData = createAdminData(db, admin)
    const read = await adminData.conversation(conversation.id)
    expect(read?.messages).toHaveLength(1)
    const list = await adminData.listConversations({ userId: member.id })
    expect(list.map(c => c.id)).toEqual([conversation.id])
  })

  test('a member cannot build it', async () => {
    const db = getDb()
    const member = await addUser(db)
    expect(() => createAdminData(db, member)).toThrow(ForbiddenError)
  })

  test('spentByUser sums per user and a member session cannot reach it', async () => {
    const db = getDb()
    const admin = await addUser(db, 'admin')
    const member = await addUser(db)
    await db.insert(modelCalls).values([
      { userId: member.id, purpose: 'chat', model: 'm', cost: 2 },
      { userId: member.id, purpose: 'chat', model: 'm', cost: 1 },
    ])
    await db
      .insert(modelCalls)
      .values({ purpose: 'summary', model: 'm', cost: 0.5 })
    const since = new Date(Date.now() - 60_000)
    const rows = await createAdminData(db, admin).spentByUser(since)
    expect(rows.find(r => r.userId === member.id)?.spent).toBeCloseTo(3)
    expect(rows.find(r => r.userId === null)?.spent).toBeCloseTo(0.5)
    expect('admin' in dataForSession(db, member)).toBe(false)
  })
})

describe('dataForSession', () => {
  test('a member gets a user layer and no admin or system key', async () => {
    const db = getDb()
    const data = dataForSession(db, await addUser(db))
    expect(Object.keys(data)).toEqual(
      expect.arrayContaining(['conversations', 'messages', 'toolCalls']),
    )
    expect('admin' in data).toBe(false)
    expect('system' in data).toBe(false)
  })

  test('an admin gets admin but never system', async () => {
    const db = getDb()
    const data = dataForSession(db, await addUser(db, 'admin'))
    expect('admin' in data).toBe(true)
    expect('system' in data).toBe(false)
  })
})

describe('the system module', () => {
  test('interruptStreamingMessages interrupts streaming messages and their running tool calls and nothing else', async () => {
    const db = getDb()
    const user = await addUser(db)
    const data = createUserData(db, user)
    const conversation = await data.conversations.create()
    const streaming = await data.messages.append({
      conversationId: conversation.id,
      role: 'assistant',
      parts: text('half'),
      status: 'streaming',
    })
    const complete = await data.messages.append({
      conversationId: conversation.id,
      role: 'assistant',
      parts: text('done'),
      status: 'complete',
    })
    const running = await data.toolCalls.record({
      conversationId: conversation.id,
      messageId: streaming?.message.id ?? '',
      toolCallId: 'r',
      name: 'ping',
      arguments: {},
    })
    const finished = await data.toolCalls.record({
      conversationId: conversation.id,
      messageId: streaming?.message.id ?? '',
      toolCallId: 'f',
      name: 'ping',
      arguments: {},
      status: 'ok',
    })
    const other = await data.toolCalls.record({
      conversationId: conversation.id,
      messageId: complete?.message.id ?? '',
      toolCallId: 'o',
      name: 'ping',
      arguments: {},
    })

    const result = await createSystemData(db).interruptStreamingMessages()
    expect(result.messages).toBeGreaterThanOrEqual(1)

    const status = async (id: string) =>
      (await db.select().from(messages).where(eq(messages.id, id)))[0]?.status
    expect(await status(streaming?.message.id ?? '')).toBe('interrupted')
    expect(await status(complete?.message.id ?? '')).toBe('complete')
    const call = async (id: string) =>
      (await db.select().from(toolCalls).where(eq(toolCalls.id, id)))[0]?.status
    expect(await call(running?.id ?? '')).toBe('interrupted')
    expect(await call(finished?.id ?? '')).toBe('ok')
    expect(await call(other?.id ?? '')).toBe('running')
  })
})
