import { eq } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import type { Db } from '../client.ts'
import { conversations, messages, modelCalls } from '../schema/index.ts'
import { withRollback } from '../testing.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

async function setup(db: Db) {
  const user = await addUser(db)
  const data = createUserData(db, user)
  const conversation = await data.conversations.create()
  const ask = await data.messages.append({
    conversationId: conversation.id,
    role: 'user',
    parts: text('hi'),
  })
  const answer = await data.messages.append({
    conversationId: conversation.id,
    parentId: ask?.message.id ?? '',
    role: 'assistant',
    parts: text('hello'),
  })
  return {
    user,
    data,
    conversation,
    ask: ask?.message.id ?? '',
    answer: answer?.message.id ?? '',
  }
}

const minute = (n: number) => new Date(Date.UTC(2026, 11, 9, 10, n))

describe('getCompaction and saveCompaction', () => {
  test('saving then reading returns the summary and its boundary', async () => {
    await withRollback(getDb(), async tx => {
      const { data, conversation, ask } = await setup(tx)
      expect(await data.conversations.getCompaction(conversation.id)).toEqual({
        summary: null,
        boundaryId: null,
        compactedAt: null,
      })
      expect(
        await data.conversations.saveCompaction(conversation.id, {
          summary: 'notes',
          boundaryMessageId: ask,
        }),
      ).toBe(true)
      expect(
        await data.conversations.getCompaction(conversation.id),
      ).toMatchObject({ summary: 'notes', boundaryId: ask })
    })
  })

  test('another user reads nothing and cannot write', async () => {
    await withRollback(getDb(), async tx => {
      const { conversation, ask } = await setup(tx)
      const other = createUserData(tx, await addUser(tx))
      expect(await other.conversations.getCompaction(conversation.id)).toBe(
        undefined,
      )
      expect(
        await other.conversations.saveCompaction(conversation.id, {
          summary: 'x',
          boundaryMessageId: ask,
        }),
      ).toBe(false)
    })
  })

  test('refuses a boundary from another conversation', async () => {
    await withRollback(getDb(), async tx => {
      const { data, conversation } = await setup(tx)
      const second = await setup(tx)
      expect(
        await data.conversations.saveCompaction(conversation.id, {
          summary: 'x',
          boundaryMessageId: second.ask,
        }),
      ).toBe(false)
    })
  })

  test('deleting the boundary message sets the boundary to null', async () => {
    await withRollback(getDb(), async tx => {
      const { data, conversation, answer } = await setup(tx)
      await data.conversations.saveCompaction(conversation.id, {
        summary: 'notes',
        boundaryMessageId: answer,
      })
      await tx.delete(messages).where(eq(messages.id, answer))
      expect(
        await data.conversations.getCompaction(conversation.id),
      ).toMatchObject({ summary: 'notes', boundaryId: null })
    })
  })
})

describe('lastChatPromptTokens', () => {
  async function call(
    db: Db,
    s: Awaited<ReturnType<typeof setup>>,
    over: Partial<typeof modelCalls.$inferInsert>,
  ) {
    await db.insert(modelCalls).values({
      userId: s.user.id,
      conversationId: s.conversation.id,
      messageId: s.answer,
      purpose: 'chat',
      model: 'm',
      ...over,
    })
  }
  const path = (s: { ask: string; answer: string }) => ({
    pathMessageIds: [s.ask, s.answer],
    after: null,
  })

  test('returns the newest chat row with tokens, ignoring other purposes and rows without tokens', async () => {
    await withRollback(getDb(), async tx => {
      const s = await setup(tx)
      await call(tx, s, { inputTokens: 1000, createdAt: minute(1) })
      await call(tx, s, { inputTokens: 2000, createdAt: minute(2) })
      await call(tx, s, {
        inputTokens: 9999,
        purpose: 'title',
        createdAt: minute(3),
      })
      await call(tx, s, {
        inputTokens: 8888,
        purpose: 'summary',
        createdAt: minute(4),
      })
      await call(tx, s, { createdAt: minute(5) })
      expect(
        await s.data.modelCalls.lastChatPromptTokens(
          s.conversation.id,
          path(s),
        ),
      ).toBe(2000)
    })
  })

  test('is unknown when there is no row', async () => {
    await withRollback(getDb(), async tx => {
      const s = await setup(tx)
      expect(
        await s.data.modelCalls.lastChatPromptTokens(
          s.conversation.id,
          path(s),
        ),
      ).toBeUndefined()
    })
  })

  test('is scoped to the conversation and the user', async () => {
    await withRollback(getDb(), async tx => {
      const s = await setup(tx)
      const other = await setup(tx)
      await call(tx, other, { inputTokens: 5000, createdAt: minute(1) })
      expect(
        await s.data.modelCalls.lastChatPromptTokens(
          s.conversation.id,
          path(s),
        ),
      ).toBeUndefined()
      expect(
        await s.data.modelCalls.lastChatPromptTokens(other.conversation.id, {
          pathMessageIds: [other.ask, other.answer],
          after: null,
        }),
      ).toBeUndefined()
    })
  })

  test('ignores a size from before the last compaction, so a stopped compaction turn does not bring it back', async () => {
    await withRollback(getDb(), async tx => {
      const s = await setup(tx)
      await call(tx, s, { inputTokens: 45_000, createdAt: minute(1) })
      await tx
        .update(conversations)
        .set({ compactedAt: minute(2) })
        .where(eq(conversations.id, s.conversation.id))
      await call(tx, s, { createdAt: minute(3) })
      expect(
        await s.data.modelCalls.lastChatPromptTokens(s.conversation.id, {
          pathMessageIds: [s.ask, s.answer],
          after: minute(2),
        }),
      ).toBeUndefined()
    })
  })

  test('ignores a row on an abandoned branch', async () => {
    await withRollback(getDb(), async tx => {
      const s = await setup(tx)
      await call(tx, s, { inputTokens: 45_000, createdAt: minute(1) })
      expect(
        await s.data.modelCalls.lastChatPromptTokens(s.conversation.id, {
          pathMessageIds: [s.ask],
          after: null,
        }),
      ).toBeUndefined()
    })
  })
})
