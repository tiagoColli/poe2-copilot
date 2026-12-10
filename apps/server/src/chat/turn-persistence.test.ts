import { createLogger } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import type { UIMessage } from 'ai'
import { describe, expect, test, vi } from 'vitest'
import { createFakeStore } from './test-data.ts'
import { createTurnPersistence } from './turn-persistence.ts'
import type { TurnResult } from './run-turn.ts'

type Part = UIMessage['parts'][number]

const toolDone = (id: string): Part =>
  ({
    type: 'tool-lookup',
    toolCallId: id,
    state: 'output-available',
    input: { q: 'a' },
    output: {
      value: 'a',
      origins: [{ source: 'poe.ninja', fetchedAt: '2026-12-09T10:00:00.000Z' }],
    },
  }) as unknown as Part

async function setup() {
  const out = capture()
  const logger = createLogger(
    { level: 'debug', nodeEnv: 'test', secrets: {} },
    out.stream,
  )
  const store = createFakeStore()
  const data = store.forUser('u1')
  const conversation = await data.conversations.create()
  const added = await data.messages.append({
    conversationId: conversation.id,
    role: 'assistant',
    parts: [],
    status: 'streaming',
  })
  const messageId = added?.message.id ?? ''
  const persistence = createTurnPersistence({
    data,
    conversationId: conversation.id,
    messageId,
    logger,
  })
  return { out, store, data, messageId, persistence }
}

const result = (over: Partial<TurnResult>): TurnResult => ({
  status: 'complete',
  parts: [],
  toolFailures: [],
  modelCalls: [],
  ...over,
})

describe('createTurnPersistence', () => {
  test('a step writes its parts with status streaming and one tool call row, with origins, once', async () => {
    const { store, data, messageId, persistence } = await setup()
    persistence.onStepEnd({
      responseMessage: { parts: [{ type: 'step-start' }, toolDone('c1')] },
    })
    persistence.onStepEnd({
      responseMessage: {
        parts: [{ type: 'step-start' }, toolDone('c1'), toolDone('c2')],
      },
    })
    await persistence.finish(
      result({ parts: [toolDone('c1'), toolDone('c2')] }),
      'complete',
    )
    const row = await data.messages.get(messageId)
    expect(row?.status).toBe('complete')
    expect(store.toolCalls().map(call => call.toolCallId)).toEqual(['c1', 'c2'])
    expect(store.toolCalls()[0]).toMatchObject({
      name: 'lookup',
      status: 'ok',
      origins: [{ source: 'poe.ninja' }],
    })
  })

  test('a step leaves the message streaming with its completed parts', async () => {
    const { data, messageId, persistence } = await setup()
    persistence.onStepEnd({
      responseMessage: { parts: [{ type: 'step-start' }, toolDone('c1')] },
    })
    await vi.waitFor(async () => {
      expect((await data.messages.get(messageId))?.parts).toHaveLength(2)
    })
    expect((await data.messages.get(messageId))?.status).toBe('streaming')
  })

  test('an error end stores the turn error with the code', async () => {
    const { data, messageId, persistence } = await setup()
    await persistence.finish(
      result({
        status: 'error',
        code: 'spend_cap',
        reason: 'refused',
        message: 'Over the limit',
      }),
      'error',
    )
    expect((await data.messages.get(messageId))?.parts).toEqual([
      {
        type: 'data-turn-error',
        data: { code: 'spend_cap', message: 'Over the limit' },
      },
    ])
  })

  test('an error with no code stores the reason', async () => {
    const { data, messageId, persistence } = await setup()
    await persistence.finish(
      result({ status: 'error', reason: 'timeout', message: 'Too slow' }),
      'error',
    )
    const parts = (await data.messages.get(messageId))?.parts
    expect(parts?.[0]).toMatchObject({ data: { code: 'timeout' } })
  })

  test('a failing write is tried once more and then logged; it never throws', async () => {
    const { out, data, messageId } = await setup()
    const update = vi
      .fn()
      .mockRejectedValueOnce(new Error('db blip'))
      .mockResolvedValue({})
    const persistence = createTurnPersistence({
      data: { ...data, messages: { ...data.messages, update } },
      conversationId: 'c',
      messageId,
      logger: createLogger(
        { level: 'debug', nodeEnv: 'test', secrets: {} },
        out.stream,
      ),
    })
    expect(await persistence.finish(result({}), 'complete')).toBe(true)
    expect(update).toHaveBeenCalledTimes(2)

    const failing = vi.fn().mockRejectedValue(new Error('gone'))
    const dead = createTurnPersistence({
      data: { ...data, messages: { ...data.messages, update: failing } },
      conversationId: 'c',
      messageId,
      logger: createLogger(
        { level: 'debug', nodeEnv: 'test', secrets: {} },
        out.stream,
      ),
    })
    expect(await dead.finish(result({}), 'complete')).toBe(false)
    expect(failing).toHaveBeenCalledTimes(2)
    expect(out.lines().some(line => line.msg === 'turn write failed')).toBe(
      true,
    )
  })

  test('a save when the answer row is gone reports false', async () => {
    const { data } = await setup()
    const gone = createTurnPersistence({
      data,
      conversationId: 'c',
      messageId: 'missing',
      logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
    })
    expect(await gone.finish(result({}), 'complete')).toBe(false)
  })
})
