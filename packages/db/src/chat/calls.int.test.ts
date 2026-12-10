import { describe, expect, test } from 'vitest'
import { modelCalls } from '../schema/index.ts'
import { withRollback } from '../testing.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

async function setup(db = getDb()) {
  const user = await addUser(db)
  const data = createUserData(db, user)
  const conversation = await data.conversations.create()
  const made = await data.messages.append({
    conversationId: conversation.id,
    role: 'assistant',
    parts: text('a'),
  })
  return { db, user, data, conversation, messageId: made?.message.id ?? '' }
}

describe('toolCalls', () => {
  test('record is an upsert; update moves running to ok; origins are stored as given', async () => {
    await withRollback(getDb(), async tx => {
      const { data, conversation, messageId } = await setup(tx)
      const input = {
        conversationId: conversation.id,
        messageId,
        toolCallId: 'call_1',
        name: 'ping',
        arguments: { message: 'x' },
      }
      const first = await data.toolCalls.record(input)
      expect(first?.status).toBe('running')
      const origin = {
        source: 'poe-ninja',
        fetchedAt: '2026-12-09T10:00:00.000Z',
      }
      const again = await data.toolCalls.record({
        ...input,
        result: { pong: true },
        status: 'ok',
        durationMs: 12,
        origins: [origin],
      })
      expect(again?.id).toBe(first?.id)
      expect(again).toMatchObject({ status: 'ok', durationMs: 12 })
      expect(again?.origins).toEqual([origin])
      const updated = await data.toolCalls.update(first?.id ?? '', {
        status: 'error',
      })
      expect(updated?.status).toBe('error')
      expect(await data.toolCalls.listFor(messageId)).toHaveLength(1)
    })
  })

  test('a call for a message of another conversation is refused', async () => {
    await withRollback(getDb(), async tx => {
      const { data, messageId } = await setup(tx)
      const other = await data.conversations.create()
      expect(
        await data.toolCalls.record({
          conversationId: other.id,
          messageId,
          toolCallId: 'x',
          name: 'ping',
          arguments: {},
        }),
      ).toBeUndefined()
    })
  })
})

describe('feedback', () => {
  test('set replaces a rating and clear removes it', async () => {
    await withRollback(getDb(), async tx => {
      const { data, messageId } = await setup(tx)
      await data.feedback.set(messageId, 'up')
      await data.feedback.set(messageId, 'down')
      expect((await data.feedback.get(messageId))?.rating).toBe('down')
      expect(await data.feedback.clear(messageId)).toBe(true)
      expect(await data.feedback.get(messageId)).toBeUndefined()
      expect(await data.feedback.clear(messageId)).toBe(false)
    })
  })
})

describe('modelCalls', () => {
  test("listSince and spentSince count only the user's rows; no cost counts as 0", async () => {
    await withRollback(getDb(), async tx => {
      const mine = await setup(tx)
      const theirs = await setup(tx)
      await tx.insert(modelCalls).values([
        { userId: mine.user.id, purpose: 'chat', model: 'm', cost: 0.25 },
        { userId: mine.user.id, purpose: 'chat', model: 'm', cost: 0.5 },
        { userId: mine.user.id, purpose: 'title', model: 'm' },
        { userId: theirs.user.id, purpose: 'chat', model: 'm', cost: 9 },
      ])
      const since = new Date(Date.now() - 60_000)
      expect(await mine.data.modelCalls.listSince(since)).toHaveLength(3)
      expect(await mine.data.modelCalls.spentSince(since)).toBeCloseTo(0.75)
      expect(
        await mine.data.modelCalls.spentSince(new Date(Date.now() + 60_000)),
      ).toBe(0)
    })
  })
})
