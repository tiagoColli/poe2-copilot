import { describe, expect, test } from 'vitest'
import { transcriptOf } from '../transcript.ts'
import { asksInsteadOfAnswering } from './ask.ts'

describe('asksInsteadOfAnswering', () => {
  test('an answer with no data tool called and a question passes', () => {
    expect(
      asksInsteadOfAnswering(
        transcriptOf({ message: '', answer: 'Which item?' }),
      ),
    ).toBe(true)
  })
  test('one with a tool call or no question fails', () => {
    const called = transcriptOf({
      message: '',
      answer: 'Which item?',
      toolCalls: [{ name: 'kb_search', input: {}, result: {}, ok: true }],
    })
    expect(asksInsteadOfAnswering(called)).toBe(false)
    expect(
      asksInsteadOfAnswering(
        transcriptOf({ message: '', answer: 'It is worth it.' }),
      ),
    ).toBe(false)
  })
})
