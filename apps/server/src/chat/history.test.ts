import type { ModelMessage, UIMessage } from 'ai'
import { describe, expect, test } from 'vitest'
import { modelHistory } from './history.ts'

type Msg = Omit<UIMessage, 'id'>

const user = (text: string): Msg => ({
  role: 'user',
  parts: [{ type: 'text', text }],
})
const assistant = (...parts: Msg['parts']): Msg => ({
  role: 'assistant',
  parts,
})
const tool = (state: string): Msg['parts'][number] =>
  ({
    type: 'tool-league_state',
    toolCallId: 'c1',
    state,
    input: { league: 'x' },
    ...(state === 'output-available' && { output: { ok: true } }),
    ...(state === 'output-error' && { errorText: 'down' }),
  }) as unknown as Msg['parts'][number]
const turnError: Msg['parts'][number] = {
  type: 'data-turn-error',
  data: { code: 'spend_cap', message: 'over the limit' },
}

function toolCalls(messages: ModelMessage[]) {
  const calls = new Set<string>()
  const results = new Set<string>()
  for (const message of messages) {
    if (typeof message.content === 'string') continue
    for (const part of message.content) {
      if (part.type === 'tool-call') calls.add(part.toolCallId)
      if (part.type === 'tool-result') results.add(part.toolCallId)
    }
  }
  return { calls: [...calls], results: [...results] }
}

describe('modelHistory', () => {
  test('keeps a stopped answer with its partial text', async () => {
    const out = await modelHistory([
      user('hi'),
      assistant({ type: 'text', text: 'partial', state: 'done' }),
    ])
    expect(out.map(m => m.role)).toEqual(['user', 'assistant'])
  })

  test('drops an error answer that holds only the turn error', async () => {
    const out = await modelHistory([
      user('hi'),
      assistant(turnError),
      user('again'),
    ])
    expect(out.map(m => m.role)).toEqual(['user', 'user'])
  })

  test('keeps a completed tool call and result of an error answer and ignores the data part', async () => {
    const out = await modelHistory([
      user('hi'),
      assistant({ type: 'step-start' }, tool('output-available'), turnError),
    ])
    const { calls, results } = toolCalls(out)
    expect(calls).toEqual(['c1'])
    expect(results).toEqual(['c1'])
    expect(JSON.stringify(out)).not.toContain('over the limit')
  })

  test('drops a tool part with no result and keeps the text', async () => {
    const out = await modelHistory([
      user('hi'),
      assistant(
        { type: 'text', text: 'looking', state: 'done' },
        tool('input-available'),
      ),
    ])
    expect(toolCalls(out).calls).toEqual([])
    expect(JSON.stringify(out)).toContain('looking')
  })

  test('drops an input-error part and omits an answer left empty', async () => {
    const out = await modelHistory([
      user('hi'),
      assistant({ type: 'step-start' }, tool('input-error')),
      user('next'),
    ])
    expect(out.map(m => m.role)).toEqual(['user', 'user'])
  })

  test('keeps an output-error tool call with its result', async () => {
    const out = await modelHistory([
      user('hi'),
      assistant(tool('output-error')),
    ])
    const { calls, results } = toolCalls(out)
    expect(calls).toEqual(['c1'])
    expect(results).toEqual(['c1'])
  })

  test('follows the path order, not any timestamp', async () => {
    const out = await modelHistory([
      user('one'),
      assistant({ type: 'text', text: 'two', state: 'done' }),
      user('three'),
    ])
    expect(JSON.stringify(out.map(m => m.content))).toMatch(/one.*two.*three/)
  })

  test('turns a pasted item into its marker, drops other data parts, and never the turn error', async () => {
    const id = '0190a1b2-0000-7000-8000-000000000001'
    const out = await modelHistory([
      {
        role: 'user',
        parts: [
          {
            type: 'data-pasted-item',
            data: {
              id,
              text: 'Item Class: Rings RAWTEXT',
              summary: 'Rare Rings "Doom Loop"',
            },
          },
          { type: 'data-other', data: { text: 'LEAKED' } },
          { type: 'text', text: 'what is it?' },
        ],
      },
      assistant(turnError),
    ])
    const text = JSON.stringify(out)
    expect(text).toContain(id)
    expect(text).toContain('Doom Loop')
    expect(text).toContain('what is it?')
    expect(text).not.toContain('RAWTEXT')
    expect(text).not.toContain('LEAKED')
  })
})
