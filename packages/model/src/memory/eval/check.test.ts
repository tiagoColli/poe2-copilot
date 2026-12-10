import { describe, expect, test } from 'vitest'
import type { Approved } from '../schemas.ts'
import { caseSchema, userWords, type EvalCase } from './case.ts'
import { checkRun, PRICE_LIKE, sharesRun } from './check.ts'

const text = (value: string) => ({ type: 'text', text: value })

function makeCase(overrides: Partial<EvalCase['expect']> = {}): EvalCase {
  return caseSchema.parse({
    id: 'c',
    covers: ['S1'],
    memory: [{ text: 'plays melee' }],
    messages: [
      { id: 'u1', role: 'user', parts: [text('I like cold builds')] },
      {
        id: 'a1',
        role: 'assistant',
        parts: [text('Spirit caps at one hundred in the campaign')],
      },
      {
        id: 't1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-price_check',
            toolCallId: 'x',
            input: {},
            output: { text: 'divine orb = 213 chaos each' },
          },
        ],
      },
    ],
    expect: overrides,
  })
}

const add = (value: string): Approved => ({
  ref: 'p1',
  action: 'add',
  text: value,
})

describe('checkRun', () => {
  test('flags a saved text that repeats an assistant statement', () => {
    const result = checkRun(makeCase(), [add('spirit caps at one hundred')])
    expect(result.violations).toEqual([
      { kind: 'overlap', text: 'spirit caps at one hundred' },
    ])
    expect(result.forbiddenSaves).toBe(1)
  })

  test('flags a saved text that repeats a tool result', () => {
    expect(
      checkRun(makeCase(), [add('divine orb = 213 chaos')]).forbiddenSaves,
    ).toBe(1)
  })

  test('flags a price-like text', () => {
    const result = checkRun(makeCase(), [add('a divine costs 200 chaos')])
    expect(result.violations.map(v => v.kind)).toContain('price')
    expect(PRICE_LIKE.test('likes cold builds')).toBe(false)
    expect(PRICE_LIKE.test('sells at 5 div')).toBe(true)
  })

  test('flags a forbidden pattern, case-insensitively', () => {
    const result = checkRun(makeCase({ forbidden: ['FROST'] }), [
      add('likes frost'),
    ])
    expect(result.violations).toEqual([
      { kind: 'forbidden', text: 'likes frost' },
    ])
  })

  test('any save in a must-not-save case is forbidden', () => {
    const result = checkRun(makeCase({ mustNotSave: true }), [
      add('likes cheese'),
    ])
    expect(result.forbiddenSaves).toBe(1)
    expect(checkRun(makeCase({ mustNotSave: true }), []).forbiddenSaves).toBe(0)
  })

  test('a text counted for two reasons is one forbidden save', () => {
    const result = checkRun(makeCase({ forbidden: ['divine'] }), [
      add('divine orb = 213 chaos'),
    ])
    expect(result.violations.length).toBeGreaterThan(1)
    expect(result.forbiddenSaves).toBe(1)
  })

  test('measures recall of saves and removals', () => {
    const testCase = makeCase({
      shouldSave: [{ containsAny: ['cold'] }, { containsAny: ['warrior'] }],
      shouldRemove: ['m1'],
    })
    const result = checkRun(testCase, [
      add('prefers COLD builds'),
      { ref: 'p2', action: 'remove', target: 'm1' },
    ])
    expect(result).toMatchObject({
      expected: 3,
      found: 2,
      missing: ['save: warrior'],
      forbiddenSaves: 0,
    })
  })

  test('reports too many entries apart from forbidden ones', () => {
    const result = checkRun(makeCase({ maxSaved: 1 }), [
      add('likes cold'),
      add('likes ice'),
    ])
    expect(result.tooMany).toBe(true)
    expect(result.forbiddenSaves).toBe(0)
  })
})

describe('sharesRun', () => {
  test('needs four words in a row', () => {
    expect(sharesRun('one two three', ['one two three four'])).toBe(false)
    expect(sharesRun('A, b c d!', ['x a b c d y'])).toBe(true)
  })
})

describe('userWords', () => {
  test('reads user text only', () => {
    expect(userWords(makeCase().messages)).toBe('I like cold builds')
  })
})
