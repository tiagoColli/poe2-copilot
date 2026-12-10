import { describe, expect, test } from 'vitest'
import { codeText, errorText } from './error-text'

describe('errorText', () => {
  test('says what a refused paste means', () => {
    expect(errorText(new Error('{"error":"too-many-items"}'))).toMatch(
      /too many pasted items/,
    )
    expect(errorText(new Error('{"error":"paste-too-long"}'))).toMatch(
      /too long/,
    )
  })

  test('uses the message, then a readable text for the code, then the code, then the text', () => {
    expect(errorText(new Error('{"message":"nope","error":"x"}'))).toBe('nope')
    expect(errorText(new Error('{"error":"unheard_of"}'))).toBe('unheard_of')
    expect(errorText(new Error('plain'))).toBe('plain')
  })

  test.each([
    ['turn_running', /already being answered/],
    ['rate_limited', /message limit/],
    ['too_many_turns', /Wait for one/],
    ['archived', /archived/],
    ['duplicate_message', /already sent/],
    ['shutting_down', /restarting/],
    ['spend_cap', /usage limit/],
    ['usage_unavailable', /usage could not be checked/],
    ['too_many_conversations', /Delete some/],
    ['conversation_damaged', /could not be read/],
    ['nothing_to_answer', /Nothing to answer/],
    ['forbidden', /not allowed/],
    ['not_found', /no longer exists/],
    ['internal', /went wrong/],
  ])(
    'a refused send with code %s reads as a sentence, not the code',
    (code, text) => {
      const shown = errorText(new Error(JSON.stringify({ error: code })))
      expect(shown).toMatch(text)
      expect(shown).not.toBe(code)
      expect(shown).not.toContain('_')
      expect(codeText(code)).toBe(shown)
    },
  )

  test('codeText has nothing for an unknown or missing code', () => {
    expect(codeText('unheard_of')).toBeUndefined()
    expect(codeText(undefined)).toBeUndefined()
  })
})
