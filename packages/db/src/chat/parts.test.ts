import { describe, expect, test } from 'vitest'
import { storableParts, StoredPartsError, validateParts } from './parts.ts'

const toolTurn = [
  { type: 'step-start' },
  {
    type: 'tool-fails_safely',
    toolCallId: 'call_1',
    state: 'output-available',
    input: { query: 'x' },
    output: { ok: false, error: { code: 'upstream', message: 'down' } },
    callProviderMetadata: {
      openrouter: {
        reasoning_details: [{ type: 'reasoning.text', text: 'secret thought' }],
      },
    },
  },
  {
    type: 'tool-crashes',
    toolCallId: 'call_2',
    state: 'output-error',
    input: { query: 'x' },
    errorText: 'boom',
  },
  { type: 'text', text: 'Both failed.', state: 'done' },
]

describe('validateParts', () => {
  test("accepts the SDK's tool turn as recorded in the spike", async () => {
    const result = await validateParts('assistant', toolTurn)
    expect(result.success).toBe(true)
  })

  test('rejects a text part with no text', async () => {
    const result = await validateParts('assistant', [{ type: 'text' }])
    expect(result.success).toBe(false)
  })

  test('reports a part type the SDK does not know', async () => {
    const result = await validateParts('assistant', [{ type: 'mystery' }])
    expect(result.success).toBe(false)
  })

  test('accepts a text part left in state done after a cut stream', async () => {
    const result = await validateParts('assistant', [
      { type: 'text', text: 'half an ans', state: 'done' },
    ])
    expect(result.success).toBe(true)
  })

  test('accepts a data-turn-error part and rejects one without a code', async () => {
    const good = await validateParts('assistant', [
      {
        type: 'data-turn-error',
        data: { code: 'spend_cap', message: 'Daily limit reached' },
      },
    ])
    expect(good.success).toBe(true)
    const bad = await validateParts('assistant', [
      { type: 'data-turn-error', data: { message: 'no code' } },
    ])
    expect(bad.success).toBe(false)
  })

  test('is async and judges each message on its own', async () => {
    const pending = validateParts('user', [{ type: 'text', text: 'hi' }])
    expect(pending).toBeInstanceOf(Promise)
    expect((await pending).success).toBe(true)
    expect((await validateParts('user', [])).success).toBe(false)
    expect((await validateParts('assistant', [])).success).toBe(true)
  })
})

describe('storableParts', () => {
  test('reasoning is not stored', () => {
    const stored = storableParts([
      { type: 'reasoning', text: 'thinking', state: 'done' },
      { type: 'text', text: 'answer' },
    ])
    expect(stored).toEqual([{ type: 'text', text: 'answer' }])
  })

  test('removes reasoning_details from a tool part and keeps other metadata', () => {
    const stored = storableParts([
      {
        type: 'tool-ping',
        toolCallId: 'c',
        state: 'output-available',
        input: {},
        output: {},
        callProviderMetadata: {
          openrouter: { reasoning_details: [1], keep: 'me' },
        },
        resultProviderMetadata: { openrouter: { reasoning_details: [2] } },
      },
    ])
    expect(stored).toEqual([
      {
        type: 'tool-ping',
        toolCallId: 'c',
        state: 'output-available',
        input: {},
        output: {},
        callProviderMetadata: { openrouter: { keep: 'me' } },
      },
    ])
  })

  test('removes reasoning_details from a text part cut mid-stream', () => {
    const stored = storableParts([
      {
        type: 'text',
        text: 'cut',
        state: 'done',
        providerMetadata: { openrouter: { reasoning_details: [1] } },
      },
    ])
    expect(stored).toEqual([{ type: 'text', text: 'cut', state: 'done' }])
  })

  test('does not change the input', () => {
    const input = [
      {
        type: 'text',
        text: 'x',
        providerMetadata: { openrouter: { reasoning_details: [1] } },
      },
    ]
    storableParts(input)
    expect(input[0]?.providerMetadata.openrouter.reasoning_details).toEqual([1])
  })
})

describe('StoredPartsError', () => {
  test('carries the reason', () => {
    const error = new StoredPartsError('bad parts')
    expect(error.message).toBe('bad parts')
    expect(error.name).toBe('StoredPartsError')
  })
})
