import { convertToModelMessages, type UIMessage } from 'ai'
import { describe, expect, test } from 'vitest'
import { originsByCallId, stubCutoff, stubOldToolResults } from './stub.ts'
import { conversation, exchange, T0, toolOutputs } from './test-turns.ts'

async function stubbed(
  ui: UIMessage[],
  { keepTurns = 6, step = 1 }: { keepTurns?: number; step?: number } = {},
) {
  const model = await convertToModelMessages(ui)
  const origins = originsByCallId(ui)
  return {
    model,
    out: stubOldToolResults(model, { keepTurns, step, origins }),
  }
}

const callId = (turn: number) =>
  `toolu_turn${String(turn).padStart(3, '0')}call0abcdefgh`

function isStub(output: unknown): boolean {
  return (
    typeof output === 'object' &&
    output !== null &&
    'value' in output &&
    typeof output.value === 'object' &&
    output.value !== null &&
    'stub' in output.value
  )
}

describe('originsByCallId', () => {
  test('maps a tool call id to its origins', () => {
    const origins = originsByCallId(exchange(1))
    expect(origins.get(callId(1))).toEqual([
      { source: 'poe.ninja', fetchedAt: T0 },
    ])
  })

  test('leaves out a result without origins and a call that has no result yet', () => {
    const none = originsByCallId(exchange(1, { origins: false }))
    expect(none.size).toBe(0)
    const pending: UIMessage[] = [
      {
        id: 'a',
        role: 'assistant',
        parts: [
          {
            type: 'tool-kb_search',
            toolCallId: 'c',
            state: 'input-available',
            input: {},
          },
        ],
      },
    ]
    expect(originsByCallId(pending).size).toBe(0)
  })
})

describe('stubOldToolResults', () => {
  test('keeps the tool call id, the source and the fetch time of an old result', async () => {
    const { out } = await stubbed(conversation(8))
    const stub = toolOutputs(out).get(callId(1))
    expect(stub).toEqual({
      type: 'json',
      value: {
        stub: true,
        tool: 'kb_search',
        id: callId(1),
        origins: [{ source: 'poe.ninja', time: T0 }],
        note: expect.stringContaining('call the tool again') as string,
      },
    })
  })

  test('uses importedAt as the time when there is no fetchedAt', async () => {
    const ui = conversation(8)
    const part = ui[1]?.parts[0]
    if (part?.type !== 'tool-kb_search') throw new Error('fixture')
    part.output = {
      origins: [{ source: 'repoe', importedAt: '2026-12-01T00:00:00Z' }],
    }
    const { out } = await stubbed(ui)
    expect(toolOutputs(out).get(callId(1))).toMatchObject({
      value: { origins: [{ source: 'repoe', time: '2026-12-01T00:00:00Z' }] },
    })
  })

  test('lists every origin in order', async () => {
    const ui = conversation(8)
    const part = ui[1]?.parts[0]
    if (part?.type !== 'tool-kb_search') throw new Error('fixture')
    part.output = {
      origins: [
        { source: 'a', fetchedAt: '2026-12-01T00:00:00Z' },
        { source: 'a', fetchedAt: '2026-12-02T00:00:00Z' },
        { source: 'b', importedAt: '2026-12-03T00:00:00Z' },
      ],
    }
    const { out } = await stubbed(ui)
    expect(toolOutputs(out).get(callId(1))).toMatchObject({
      value: {
        origins: [
          { source: 'a', time: '2026-12-01T00:00:00Z' },
          { source: 'a', time: '2026-12-02T00:00:00Z' },
          { source: 'b', time: '2026-12-03T00:00:00Z' },
        ],
      },
    })
  })

  test('stubs an empty origins list with no sources', async () => {
    const ui = conversation(8)
    const part = ui[1]?.parts[0]
    if (part?.type !== 'tool-kb_search') throw new Error('fixture')
    part.output = { origins: [] }
    const { out } = await stubbed(ui)
    expect(toolOutputs(out).get(callId(1))).toMatchObject({
      value: { stub: true, origins: [] },
    })
  })

  test('leaves a result without origins whole', async () => {
    const { model, out } = await stubbed(conversation(8, { origins: false }))
    expect(out).toEqual(model)
  })

  test('leaves a tool error whole', async () => {
    const ui = conversation(8)
    ui[1] = {
      id: 'a1',
      role: 'assistant',
      parts: [
        {
          type: 'tool-kb_search',
          toolCallId: callId(1),
          state: 'output-error',
          input: {},
          errorText: 'boom',
        },
        { type: 'text', text: 'sorry' },
      ],
    }
    const { out } = await stubbed(ui)
    expect(isStub(toolOutputs(out).get(callId(1)))).toBe(false)
  })

  test('never invents a stub for a call id missing from the origins', async () => {
    const ui = conversation(8)
    const model = await convertToModelMessages(ui)
    const out = stubOldToolResults(model, {
      keepTurns: 6,
      step: 1,
      origins: new Map(),
    })
    expect(out).toEqual(model)
  })

  test('keeps the oldest kept turn whole and stubs the one before it', async () => {
    // 12 user messages, the 12th new: 11 completed turns, kept 6..11
    const { out } = await stubbed(conversation(11))
    const outputs = toolOutputs(out)
    expect(isStub(outputs.get(callId(5)))).toBe(true)
    expect(isStub(outputs.get(callId(6)))).toBe(false)
    expect(isStub(outputs.get(callId(11)))).toBe(false)
  })

  test('moves the stub cutoff in steps of 3', async () => {
    const cutoffs: number[] = []
    for (const completed of [9, 10, 11, 12, 14, 15]) {
      const { out } = await stubbed(conversation(completed), { step: 3 })
      const outputs = toolOutputs(out)
      let last = 0
      for (let turn = 1; turn <= completed; turn += 1) {
        if (isStub(outputs.get(callId(turn)))) last = turn
      }
      cutoffs.push(last)
    }
    expect(cutoffs).toEqual([3, 3, 3, 6, 6, 9])
  })

  test('stubs nothing with 6 or fewer completed turns', async () => {
    const { model, out } = await stubbed(conversation(6))
    expect(out).toEqual(model)
  })

  test('does not change its input', async () => {
    const { model } = await stubbed(conversation(8))
    const snapshot = structuredClone(model)
    const origins = originsByCallId(conversation(8))
    stubOldToolResults(model, { keepTurns: 6, step: 1, origins })
    expect(model).toEqual(snapshot)
  })

  test('numbers turns from before a folded part when told how many it held', async () => {
    const ui = conversation(13).slice(2 * 4) // turns 5..13 and the new message
    const model = await convertToModelMessages(ui)
    const out = stubOldToolResults(model, {
      keepTurns: 6,
      step: 3,
      origins: originsByCallId(ui),
      turnOffset: 4,
    })
    const outputs = toolOutputs(out)
    expect(isStub(outputs.get(callId(5)))).toBe(true)
    expect(isStub(outputs.get(callId(6)))).toBe(true)
    expect(isStub(outputs.get(callId(7)))).toBe(false)
  })
})

describe('stubCutoff', () => {
  test.each([
    [6, 6, 1, 0],
    [7, 6, 1, 1],
    [11, 6, 1, 5],
    [11, 6, 3, 3],
    [12, 6, 3, 6],
    [9, 6, 3, 3],
  ])(
    '%i completed turns, keep %i, step %i: cutoff %i',
    (completed, keep, step, cutoff) => {
      expect(stubCutoff(completed, keep, step)).toBe(cutoff)
    },
  )
})
