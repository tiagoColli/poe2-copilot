import { tool, type UIMessage } from 'ai'
import { z } from 'zod'
import { describe, expect, test } from 'vitest'
import { prepareHistory, SUMMARY_PREFIX } from './prepare-history.ts'
import { conversation, toolOutputs } from './test-turns.ts'

const callId = (turn: number) =>
  `toolu_turn${String(turn).padStart(3, '0')}call0abcdefgh`

function isStub(output: unknown): boolean {
  return JSON.stringify(output).includes('"stub":true')
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v)
    Object.freeze(value)
  }
  return value
}

const base = { keepTurns: 6, step: 1 }

describe('prepareHistory', () => {
  test('stubs results older than the last 6 completed turns and keeps newer ones whole', async () => {
    const history = await prepareHistory({
      path: conversation(11),
      compaction: undefined,
      ...base,
    })
    const outputs = toolOutputs(history)
    expect(isStub(outputs.get(callId(5)))).toBe(true)
    expect(isStub(outputs.get(callId(6)))).toBe(false)
  })

  test('moves the stub cutoff in steps of 3', async () => {
    const stubbedTurns = async (completed: number) => {
      const outputs = toolOutputs(
        await prepareHistory({
          path: conversation(completed),
          compaction: undefined,
          keepTurns: 6,
          step: 3,
        }),
      )
      return [...outputs.values()].filter(isStub).length
    }
    expect([
      await stubbedTurns(9),
      await stubbedTurns(10),
      await stubbedTurns(11),
      await stubbedTurns(12),
    ]).toEqual([3, 3, 3, 6])
  })

  test('puts the summary first and drops the folded messages after a valid boundary', async () => {
    const path = conversation(9)
    const history = await prepareHistory({
      path,
      compaction: { summary: 'SUMMARY TEXT', boundaryId: 'a3' },
      ...base,
    })
    expect(history[0]).toEqual({
      role: 'user',
      content: `${SUMMARY_PREFIX}\nSUMMARY TEXT`,
    })
    expect(history[1]).toMatchObject({ role: 'user' })
    expect(JSON.stringify(history)).not.toContain('question 3')
    expect(JSON.stringify(history)).toContain('question 4')
    const users = history.filter(m => m.role === 'user')
    expect(users).toHaveLength(1 + 6 + 1)
  })

  test('sends the full path when the boundary is not on it', async () => {
    const history = await prepareHistory({
      path: conversation(3),
      compaction: { summary: 'S', boundaryId: 'gone' },
      ...base,
    })
    expect(JSON.stringify(history)).not.toContain(SUMMARY_PREFIX)
    expect(JSON.stringify(history)).toContain('question 1')
  })

  test('numbers stubbed turns from the start of the path, not from the boundary', async () => {
    const path = conversation(13)
    const history = await prepareHistory({
      path,
      compaction: { summary: 'S', boundaryId: 'a4' },
      keepTurns: 6,
      step: 3,
    })
    const outputs = toolOutputs(history)
    expect(isStub(outputs.get(callId(5)))).toBe(true)
    expect(isStub(outputs.get(callId(6)))).toBe(true)
    expect(isStub(outputs.get(callId(7)))).toBe(false)
  })

  test('does not change the stored messages', async () => {
    const path = deepFreeze(conversation(11))
    await expect(
      prepareHistory({
        path,
        compaction: { summary: 'S', boundaryId: 'a3' },
        ...base,
      }),
    ).resolves.toBeDefined()
    expect(path).toHaveLength(23)
  })

  test('still yields a stub with its origins for a tool with toModelOutput', async () => {
    const kb_search = tool({
      inputSchema: z.object({}),
      execute: () => ({ body: '' }),
      toModelOutput: () => ({ type: 'text', value: 'REDUCED TEXT' }),
    })
    const history = await prepareHistory({
      path: conversation(11),
      compaction: undefined,
      tools: { kb_search },
      ...base,
    })
    const outputs = toolOutputs(history)
    expect(isStub(outputs.get(callId(5)))).toBe(true)
    expect(outputs.get(callId(11))).toEqual({
      type: 'text',
      value: 'REDUCED TEXT',
    })
  })

  test('leaves out a stored turn error', async () => {
    const path: UIMessage[] = [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          { type: 'text', text: 'partial' },
          { type: 'data-turn-error', data: { code: 'x', message: 'SECRET' } },
        ],
      },
      { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'again' }] },
    ]
    const history = await prepareHistory({
      path,
      compaction: undefined,
      ...base,
    })
    expect(JSON.stringify(history)).not.toContain('SECRET')
  })
})
