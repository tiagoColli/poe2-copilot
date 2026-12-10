import { eq } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import { modelCalls } from '../schema/index.ts'
import { createModelCallRecorder } from '../system.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

async function row(id: string) {
  const [found] = await getDb()
    .select()
    .from(modelCalls)
    .where(eq(modelCalls.id, id))
  return found
}

describe('the system recorder', () => {
  test('opens a row with no user and updates it', async () => {
    const recorder = createModelCallRecorder(getDb())
    const id = await recorder.open({ purpose: 'summary', model: 'm1' })
    expect(await row(id)).toMatchObject({
      purpose: 'summary',
      model: 'm1',
      userId: null,
      conversationId: null,
    })
    await recorder.update(id, {
      generationId: 'gen-1',
      provider: 'Anthropic',
      inputTokens: 10,
      outputTokens: 5,
      cachedTokens: 2,
      cost: 0.00012345,
      ended: 'stop',
    })
    expect(await row(id)).toMatchObject({
      generationId: 'gen-1',
      provider: 'Anthropic',
      inputTokens: 10,
      outputTokens: 5,
      cachedTokens: 2,
      cost: 0.00012345,
      ended: 'stop',
    })
  })

  test('records the user it is given', async () => {
    const db = getDb()
    const user = await addUser(db)
    const id = await createModelCallRecorder(db).open({
      purpose: 'chat',
      model: 'm',
      userId: user.id,
    })
    expect((await row(id))?.userId).toBe(user.id)
  })

  test('every purpose and end the model package knows satisfies the checks', async () => {
    const recorder = createModelCallRecorder(getDb())
    for (const purpose of ['chat', 'title', 'summary', 'memory'] as const) {
      const id = await recorder.open({ purpose, model: 'm' })
      for (const ended of [
        'stop',
        'length',
        'content-filter',
        'tool-calls',
        'error',
        'other',
        'aborted',
      ] as const) {
        await recorder.update(id, { ended })
      }
    }
  })
})

describe('the user recorder', () => {
  test('forces its own user even when a call names another', async () => {
    const db = getDb()
    const a = await addUser(db)
    const b = await addUser(db)
    const mine = createUserData(db, a)
    const theirs = createUserData(db, b)
    const conversation = await mine.conversations.create()
    const made = await mine.messages.append({
      conversationId: conversation.id,
      role: 'user',
      parts: text('hi'),
    })
    const id = await mine.modelCalls.recorder.open({
      purpose: 'chat',
      model: 'm',
      userId: b.id,
      conversationId: conversation.id,
      messageId: made?.message.id ?? '',
    })
    expect(await row(id)).toMatchObject({
      userId: a.id,
      conversationId: conversation.id,
      messageId: made?.message.id,
    })
    await theirs.modelCalls.recorder.update(id, { cost: 5 })
    expect((await row(id))?.cost).toBeNull()
    expect(await theirs.modelCalls.listSince(new Date(0))).toEqual([])
    await mine.modelCalls.recorder.update(id, { cost: 0.5, provider: 'P' })
    expect(await mine.modelCalls.listSince(new Date(0))).toHaveLength(1)
    expect(await row(id)).toMatchObject({ cost: 0.5, provider: 'P' })
  })
})
