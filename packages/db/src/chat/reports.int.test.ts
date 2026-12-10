import { eq } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import { capture } from '@poe2/core/testing'
import { createLogger } from '@poe2/core'
import { conversations, messageReports, messages } from '../schema/index.ts'
import { PURGED_CONVERSATION_TABLES, purgeConversations } from './retention.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import { NotAnAnswerError, parseReportCopy, StreamingError } from './reports.ts'
import { createUserData } from './user-data.ts'
import { createSystemData } from './system.ts'

const getDb = useScratchDb()

async function setup(
  options: { logger?: ReturnType<typeof createLogger> } = {},
) {
  const db = getDb()
  const user = await addUser(db)
  const data = createUserData(db, user, options)
  const conversation = await data.conversations.create()
  const question = await data.messages.append({
    conversationId: conversation.id,
    role: 'user',
    parts: text('how much is a divine?'),
  })
  const questionId = question?.message.id ?? ''
  const answer = await data.messages.append({
    conversationId: conversation.id,
    parentId: questionId,
    role: 'assistant',
    parts: [
      { type: 'step-start' },
      {
        type: 'tool-load_skill',
        toolCallId: 'call_1',
        state: 'output-available',
        input: { name: 'trade' },
        output: { found: true, name: 'trade' },
      },
      { type: 'text', text: 'About 200 chaos.', state: 'done' },
    ],
  })
  const answerId = answer?.message.id ?? ''
  return { db, user, data, conversation, questionId, answerId }
}

describe('reports.create', () => {
  test('a report stores a copy and an optional comment', async () => {
    const { data, answerId, conversation, questionId } = await setup()
    const made = await data.reports.create({
      messageId: answerId,
      conversationId: conversation.id,
      comment: '  wrong price  ',
      loadedSkills: ['trade'],
    })
    expect(made?.created).toBe(true)
    expect(made?.report.comment).toBe('wrong price')
    const parsed = parseReportCopy(made?.report.snapshot)
    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    expect(parsed.copy.answer.id).toBe(answerId)
    expect(parsed.copy.path.map(m => m.id)).toEqual([questionId])
    expect(parsed.copy.loadedSkills).toEqual(['trade'])
    expect(await data.reports.listForConversation(conversation.id)).toEqual([
      answerId,
    ])
  })

  test('a report with no comment, or only spaces, stores null', async () => {
    const { data, answerId, conversation } = await setup()
    const made = await data.reports.create({
      messageId: answerId,
      conversationId: conversation.id,
      comment: '   ',
    })
    expect(made?.report.comment).toBeNull()
  })

  test('a second call returns the same report, replaces the comment and keeps the copy', async () => {
    const { data, answerId, conversation } = await setup()
    const first = await data.reports.create({
      messageId: answerId,
      conversationId: conversation.id,
      comment: 'one',
    })
    const second = await data.reports.create({
      messageId: answerId,
      conversationId: conversation.id,
      comment: 'two',
      loadedSkills: ['other'],
    })
    expect(second?.created).toBe(false)
    expect(second?.report.id).toBe(first?.report.id)
    expect(second?.report.comment).toBe('two')
    expect(second?.report.snapshot).toEqual(first?.report.snapshot)
  })

  test('two simultaneous first reports end in one row and no error', async () => {
    const { db, data, answerId, conversation } = await setup()
    const results = await Promise.all([
      data.reports.create({
        messageId: answerId,
        conversationId: conversation.id,
        comment: 'a',
      }),
      data.reports.create({
        messageId: answerId,
        conversationId: conversation.id,
        comment: 'b',
      }),
    ])
    expect(results.every(r => r !== undefined)).toBe(true)
    expect(
      await db
        .select()
        .from(messageReports)
        .where(eq(messageReports.messageId, answerId)),
    ).toHaveLength(1)
  })

  test("the copy holds the conversation's session block, and null when there is none", async () => {
    const { data, answerId, conversation } = await setup()
    const none = await data.reports.create({
      messageId: answerId,
      conversationId: conversation.id,
    })
    const parsedNone = parseReportCopy(none?.report.snapshot)
    expect(parsedNone.success && parsedNone.copy.sessionBlock).toBeNull()

    const other = await setup()
    await other.data.conversations.setSessionContext(other.conversation.id, {
      version: 1,
      text: 'League: Dawn, day 3',
    })
    const made = await other.data.reports.create({
      messageId: other.answerId,
      conversationId: other.conversation.id,
    })
    const parsed = parseReportCopy(made?.report.snapshot)
    expect(parsed.success && parsed.copy.sessionBlock).toBe(
      'League: Dawn, day 3',
    )
  })

  test('the copy holds the tool calls of the answer', async () => {
    const { data, answerId, conversation } = await setup()
    await data.toolCalls.record({
      conversationId: conversation.id,
      messageId: answerId,
      toolCallId: 'call_1',
      name: 'price_check',
      arguments: { item: 'divine' },
      result: { chaos: 200 },
      status: 'ok',
    })
    const made = await data.reports.create({
      messageId: answerId,
      conversationId: conversation.id,
    })
    const parsed = parseReportCopy(made?.report.snapshot)
    expect(parsed.success && parsed.copy.toolCalls[0]).toMatchObject({
      name: 'price_check',
      result: { chaos: 200 },
    })
  })

  test('an answer with invalid parts is stored raw with partsValid false', async () => {
    const { db, data, answerId, conversation } = await setup()
    await db
      .update(messages)
      .set({ parts: [{ type: 'mystery' }] })
      .where(eq(messages.id, answerId))
    const made = await data.reports.create({
      messageId: answerId,
      conversationId: conversation.id,
    })
    const parsed = parseReportCopy(made?.report.snapshot)
    expect(parsed.success && parsed.copy.answer.partsValid).toBe(false)
  })

  test('a path message with invalid parts is listed in pathProblems', async () => {
    const { db, data, answerId, questionId, conversation } = await setup()
    await db
      .update(messages)
      .set({ parts: [{ type: 'mystery' }] })
      .where(eq(messages.id, questionId))
    const made = await data.reports.create({
      messageId: answerId,
      conversationId: conversation.id,
    })
    const parsed = parseReportCopy(made?.report.snapshot)
    expect(parsed.success && parsed.copy.pathProblems).toEqual([questionId])
  })

  test('refuses a user message and a streaming answer', async () => {
    const { data, questionId, conversation } = await setup()
    await expect(
      data.reports.create({
        messageId: questionId,
        conversationId: conversation.id,
      }),
    ).rejects.toBeInstanceOf(NotAnAnswerError)
    const streaming = await data.messages.append({
      conversationId: conversation.id,
      parentId: questionId,
      role: 'assistant',
      status: 'streaming',
      parts: text(''),
    })
    await expect(
      data.reports.create({
        messageId: streaming?.message.id ?? '',
        conversationId: conversation.id,
      }),
    ).rejects.toBeInstanceOf(StreamingError)
  })

  test("another user's message and a message under the wrong conversation find nothing and write nothing", async () => {
    const { db, data, answerId, conversation } = await setup()
    const stranger = createUserData(db, await addUser(db))
    expect(
      await stranger.reports.create({
        messageId: answerId,
        conversationId: conversation.id,
      }),
    ).toBeUndefined()
    const elsewhere = await data.conversations.create()
    expect(
      await data.reports.create({
        messageId: answerId,
        conversationId: elsewhere.id,
      }),
    ).toBeUndefined()
    expect(
      await db
        .select()
        .from(messageReports)
        .where(eq(messageReports.messageId, answerId)),
    ).toHaveLength(0)
  })

  test('logs ids and sizes, never the comment or the copy', async () => {
    const out = capture()
    const logger = createLogger(
      { level: 'info', nodeEnv: 'test', secrets: {} },
      out.stream,
    )
    const { data, answerId, conversation } = await setup({ logger })
    await data.reports.create({
      messageId: answerId,
      conversationId: conversation.id,
      comment: 'secret comment words',
    })
    const logs = out.text()
    expect(logs).toContain('report saved')
    expect(logs).toContain('copyBytes')
    expect(logs).not.toContain('secret comment words')
    expect(logs).not.toContain('About 200 chaos')
  })
})

describe('what happens to a copy', () => {
  test('deleting the conversation leaves the copy', async () => {
    const { db, data, answerId, conversation } = await setup()
    await data.reports.create({
      messageId: answerId,
      conversationId: conversation.id,
    })
    await data.conversations.delete(conversation.id)
    expect(
      await db
        .select()
        .from(messageReports)
        .where(eq(messageReports.messageId, answerId)),
    ).toHaveLength(1)
  })

  test('removing the message rows the way the purge does leaves the copy', async () => {
    const { db, data, answerId, conversation } = await setup()
    await data.reports.create({
      messageId: answerId,
      conversationId: conversation.id,
    })
    expect(PURGED_CONVERSATION_TABLES.map(e => e.table)).not.toContain(
      'message_reports',
    )
    await db
      .update(messages)
      .set({ createdAt: new Date('2020-01-01T00:00:00Z') })
      .where(eq(messages.conversationId, conversation.id))
    const purged = await purgeConversations(db, [conversation.id], {
      before: new Date(),
    })
    expect(purged.purged).toEqual([conversation.id])
    expect(
      await db
        .select()
        .from(messageReports)
        .where(eq(messageReports.messageId, answerId)),
    ).toHaveLength(1)
    expect(
      (
        await db
          .select()
          .from(conversations)
          .where(eq(conversations.id, conversation.id))
      )[0]?.archivedAt,
    ).not.toBeNull()
  })

  test('deleting the user deletes their copies', async () => {
    const { db, user, data, answerId, conversation } = await setup()
    await data.reports.create({
      messageId: answerId,
      conversationId: conversation.id,
    })
    await createSystemData(db).deleteUser(user.id)
    expect(
      await db
        .select()
        .from(messageReports)
        .where(eq(messageReports.userId, user.id)),
    ).toHaveLength(0)
  })
})
