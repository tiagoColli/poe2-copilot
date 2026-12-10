import { describe, expect, test } from 'vitest'
import {
  MESSAGE_MAX_CHARS,
  TOOL_INPUT_MAX_CHARS,
  TRANSCRIPT_MAX_CHARS,
  renderTranscript,
  type SummaryMessage,
} from './transcript.ts'

const user = (text: string): SummaryMessage => ({
  role: 'user',
  parts: [{ type: 'text', text }],
})
const assistant = (...parts: SummaryMessage['parts']): SummaryMessage => ({
  role: 'assistant',
  parts,
})
const say = (text: string) => ({ type: 'text', text })

describe('renderTranscript', () => {
  test('renders user and assistant text', () => {
    const { text } = renderTranscript([user('hello'), assistant(say('hi'))])
    expect(text).toBe('User: hello\n\nAssistant: hi')
  })

  test('renders a tool part as one line with its id, source and time', () => {
    const { text } = renderTranscript([
      assistant({
        type: 'tool-kb_search',
        toolCallId: 'toolu_01EMtgQ85wPznFXZigSpNM6h',
        state: 'output-available',
        input: { query: 'life' },
        output: {
          secret: 'RESULT-BODY',
          origins: [{ source: 'poe.ninja', fetchedAt: '2026-12-09T10:00:00Z' }],
        },
      }),
    ])
    expect(text).toBe(
      'Assistant: [tool kb_search toolu_01EMtgQ85wPznFXZigSpNM6h poe.ninja 2026-12-09T10:00:00Z {"query":"life"}]',
    )
    expect(text).not.toContain('RESULT-BODY')
  })

  test('leaves out reasoning and a tool result', () => {
    const { text } = renderTranscript([
      assistant({ type: 'reasoning', text: 'PRIVATE THOUGHT' }, say('answer')),
    ])
    expect(text).toBe('Assistant: answer')
  })

  test('cuts a message at 2000 characters and a tool input at 200', () => {
    const long = renderTranscript([user('x'.repeat(5000))]).text
    expect(long).toBe(`User: ${'x'.repeat(MESSAGE_MAX_CHARS)}`)
    const { text } = renderTranscript([
      assistant({
        type: 'tool-t',
        toolCallId: 'c',
        state: 'output-available',
        input: { q: 'y'.repeat(500) },
        output: {},
      }),
    ])
    expect(text.match(/y+/)?.[0]?.length).toBeLessThan(TOOL_INPUT_MAX_CHARS)
  })

  test('renders a skill marker only for a name passed in', () => {
    const load = (name: string) => ({
      type: 'tool-load_skill',
      toolCallId: 'c',
      state: 'output-available',
      input: { name },
      output: { name, found: true },
    })
    const messages = [assistant(load('economy'), load('other'))]
    expect(renderTranscript(messages, { loadedSkills: ['economy'] }).text).toBe(
      'Assistant: [skill loaded: economy]',
    )
    expect(renderTranscript(messages).text).toBe('')
  })

  test('renders a pasted item as its id only', () => {
    const id = '0193f5a0-7b2c-7c3e-9a1d-3f6e8b2c4d5a'
    const { text, knownIds } = renderTranscript([
      {
        role: 'user',
        parts: [
          say('what is this'),
          {
            type: 'data-pasted-item',
            data: { id, text: 'RAW', summary: 'Life 120 SUMMARY' },
          },
        ],
      },
    ])
    expect(text).toBe(`User: what is this\n[pasted item ${id}]`)
    expect(knownIds).toContain(id)
  })

  test('returns the numbers the user typed and the ids in tool inputs', () => {
    const { userNumbers, knownIds } = renderTranscript([
      user('budget 5 divines, level 90'),
      assistant(say('it costs 150'), {
        type: 'tool-t',
        toolCallId: 'c',
        state: 'output-available',
        input: { id: 'IncreasedLife1', league: 'HC Forbidden Rites' },
        output: {},
      }),
    ])
    expect([...userNumbers].sort()).toEqual(['5', '90'])
    expect(knownIds).toContain('IncreasedLife1')
  })

  test('a number written into a tool input is not an id the summary may repeat', () => {
    const { knownIds } = renderTranscript([
      assistant({
        type: 'tool-t',
        toolCallId: 'c',
        state: 'output-available',
        input: { min: '12000', query: 'mirror 15000 divine', id: 'Item-12' },
        output: {},
      }),
    ])
    expect(knownIds).not.toContain('12000')
    expect(knownIds).not.toContain('15000')
    expect(knownIds).toContain('mirror')
    expect(knownIds).toContain('Item-12')
  })

  test('keeps the previous summary and drops the oldest messages over the cap', () => {
    const messages = Array.from({ length: 500 }, (_, i) =>
      user(`message-${String(i).padStart(3, '0')} ${'z'.repeat(500)}`),
    )
    const { text } = renderTranscript(messages, {
      previousSummary: 'PREVIOUS SUMMARY',
    })
    expect(text.length).toBeLessThanOrEqual(TRANSCRIPT_MAX_CHARS)
    expect(text).toContain('PREVIOUS SUMMARY')
    expect(text).toContain('message-499')
    expect(text).not.toContain('message-000')
  })

  test('reads numbers only from the messages it keeps', () => {
    const messages = [
      user(`old 777 ${'z'.repeat(1900)}`),
      ...Array.from({ length: 40 }, () => user('y'.repeat(1900))),
    ]
    const { userNumbers } = renderTranscript(messages)
    expect(userNumbers.has('777')).toBe(false)
  })
})
