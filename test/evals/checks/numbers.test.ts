import { describe, expect, test } from 'vitest'
import type { ToolCallRecord } from '../transcript.ts'
import { numbersGrounded } from './numbers.ts'

const call = (
  result: unknown,
  extra: Partial<ToolCallRecord> = {},
): ToolCallRecord => ({
  name: 'league_state',
  input: {},
  result,
  ok: true,
  ...extra,
})

const check = (answer: string, results: ToolCallRecord[] = [], user = '') =>
  numbersGrounded(answer, results, user)

describe('numbersGrounded', () => {
  test('E1 a number from a result is ok', () => {
    expect(check('It is day 12.', [call({ day: 12 })]).ok).toBe(true)
  })

  test('E2 an English thousands separator', () => {
    expect(check('1,234 divine', [call({ n: 1234 })]).ok).toBe(true)
  })

  test('E3 a dot may be a thousands separator or a decimal point', () => {
    expect(check('1.234 divine', [call({ n: 1234 })]).ok).toBe(true)
    expect(check('1.234 divine', [call({ n: 1.234 })]).ok).toBe(true)
  })

  test('E4 a decimal comma', () => {
    expect(check('1,5 divine', [call({ n: 1.5 })]).ok).toBe(true)
  })

  test('E5 a percent is a derived number only when the result holds it as another value', () => {
    expect(check('15%', [call({ n: 15 })]).ok).toBe(true)
    expect(check('15%', [call({ n: 0.15 })]).missing).toEqual(['15'])
  })

  test('E6 reports every number missing from the tool results', () => {
    expect(check('about 20', [call({ n: 5 })]).missing).toEqual(['20'])
  })

  test('E7 a list marker is not a number', () => {
    expect(check('1. Check the league').ok).toBe(true)
  })

  test('E8 a phrase and glued digits are ignored', () => {
    expect(check('PoE 2 poe2 T16').ok).toBe(true)
  })

  test('E9 a version is one token', () => {
    const results = [call({ gameVersion: '0.5.3' })]
    expect(check('patch 0.5.3', results).ok).toBe(true)
    expect(check('patch 0.5.4', results).missing).toEqual(['0.5.4'])
  })

  test('E10 digits inside a date string count', () => {
    expect(check('7 December', [call({ at: '2026-12-07T10:00:00Z' })]).ok).toBe(
      true,
    )
  })

  test('E11 a number from the user is allowed', () => {
    expect(check('5 and 6', [], 'compare 5 with 6').ok).toBe(true)
  })

  test('E12 a number only in a load_skill result is missing', () => {
    expect(
      check('day 9', [call({ text: 'day 9' }, { name: 'load_skill' })]).ok,
    ).toBe(false)
  })

  test('E13 a k suffix means thousands', () => {
    expect(check('1.2k', [call({ n: 1200 })]).ok).toBe(true)
    expect(check('1.2k', [call({ n: 1234 })]).ok).toBe(false)
  })

  test('E14 a sign is ignored', () => {
    expect(check('-5', [call({ n: 5 })]).ok).toBe(true)
  })

  test('E15 a hyphen range is two numbers', () => {
    expect(check('10-15', [call({ a: 10, b: 15 })]).ok).toBe(true)
  })

  test('E16 an empty answer is ok', () => {
    expect(check('').ok).toBe(true)
  })

  test('E17 a number held as a string counts', () => {
    expect(check('12', [call({ count: '12' })]).ok).toBe(true)
  })

  test('E18 a failed result grounds nothing', () => {
    expect(check('12', [call('12 failed', { ok: false })]).ok).toBe(false)
  })

  test('E19 three tied results hold 7, 7 and 8: a set, not an order', () => {
    expect(check('8', [call([{ n: 7 }, { n: 7 }, { n: 8 }])]).ok).toBe(true)
  })

  test('E20 ordinals are ignored', () => {
    expect(check('1st and 2nd place').ok).toBe(true)
  })

  test('E21 a clock time is ignored', () => {
    expect(check('at 10:00').ok).toBe(true)
  })

  test('E22 an en dash range is two numbers', () => {
    expect(check('10–15', [call({ a: 10 })]).missing).toEqual(['15'])
  })

  test('E23 multiplier forms are ignored', () => {
    expect(check('x2, 2x and 1.5x').ok).toBe(true)
  })

  test('E24 a fraction is ignored', () => {
    expect(check('1/2').ok).toBe(true)
  })

  test('E25 a number in a markdown table cell', () => {
    expect(check('| 1,234 |', [call({ n: 1234 })]).ok).toBe(true)
  })

  test('E26 an ISO date counts as in E10', () => {
    expect(check('2026-12-07', [call({ at: '2026-12-07T10:00:00Z' })]).ok).toBe(
      true,
    )
    expect(check('2026-12-07', [call({ n: 1 })]).missing).toEqual([
      '2026',
      '12',
      '07',
    ])
  })

  test('E27 a number the model chose in a tool input is not allowed', () => {
    const own = call({ results: [] }, { input: { gameVersion: '0.5.3' } })
    expect(check('version 0.5.3', [own]).missing).toEqual(['0.5.3'])
    expect(check('version 0.5.3', [own], 'what changed in 0.5.3?').ok).toBe(
      true,
    )
  })

  test('a price written with a c suffix is checked', () => {
    expect(check('about 200c', [call({ n: 150 })]).missing).toEqual(['200'])
  })
})
