import { describe, expect, test } from 'vitest'
import { checkSummary } from './check-summary.ts'

const digit = (numbers: string[]) => ({
  ok: false,
  issues: ['digit'],
  numbers,
})

describe('checkSummary', () => {
  test.each([
    ['plain text', 'Goal: price a body armour. Decisions: none yet.'],
    ['a uuid', 'item 0193f5a0-7b2c-7c3e-9a1d-3f6e8b2c4d5a'],
    [
      'a tool call id and a date-time',
      'result toolu_01EMtgQ85wPznFXZigSpNM6h fetched 2026-12-09T10:00:00Z',
    ],
    ['a tool call id in parentheses', '(toolu_01EMtgQ85wPznFXZigSpNM6h)'],
    [
      'a date-time with a fraction and an offset',
      '2026-12-09T10:00:00.123+02:00',
    ],
    ['a plain date', 'as of 2026-12-09'],
  ])('passes %s', (_name, text) => {
    expect(checkSummary(text)).toEqual({ ok: true })
  })

  test('fails a summary with a digit outside ids, dates and numbers the user typed', () => {
    expect(checkSummary('the divine is 82 chaos')).toEqual(digit(['82']))
    expect(checkSummary('as of 2026-12-09, 3 resists')).toEqual(digit(['3']))
  })

  test('reads a full-width digit as a digit', () => {
    expect(checkSummary('８２')).toMatchObject({ ok: false, issues: ['digit'] })
  })

  test.each(['²', '½', 'Ⅻ'])('fails the number character %s', char => {
    expect(checkSummary(`level ${char}`)).toMatchObject({
      ok: false,
      issues: ['digit'],
    })
  })

  test('reports an empty or blank text as empty only', () => {
    expect(checkSummary('')).toEqual({
      ok: false,
      issues: ['empty'],
      numbers: [],
    })
    expect(checkSummary('   ')).toEqual({
      ok: false,
      issues: ['empty'],
      numbers: [],
    })
  })

  test('does not mask a uuid with a non-hex character', () => {
    expect(
      checkSummary('item 0193f5a0-7b2c-7c3e-9a1d-3f6e8b2c4d5g'),
    ).toMatchObject({ ok: false, issues: ['digit'] })
  })

  test.each(['patch 0.4.1', '3.5%', '12/09'])('fails %s', text => {
    expect(checkSummary(text)).toMatchObject({ ok: false, issues: ['digit'] })
  })

  test('reports a text over 4000 characters as too long', () => {
    expect(checkSummary('a'.repeat(4001))).toEqual({
      ok: false,
      issues: ['too-long'],
      numbers: [],
    })
    expect(checkSummary('a'.repeat(4000))).toEqual({ ok: true })
  })

  test('lists too-long before digit', () => {
    expect(checkSummary(`${'a'.repeat(4000)} 7`)).toEqual({
      ok: false,
      issues: ['too-long', 'digit'],
      numbers: ['7'],
    })
  })

  test('does not take recall_5 or call_82 for tool call ids', () => {
    expect(checkSummary('recall_5')).toEqual(digit(['5']))
    expect(checkSummary('call_82')).toEqual(digit(['82']))
  })

  test('keeps a number the user typed, compared as a whole run', () => {
    const user = { allowedNumbers: ['5', '90'] }
    expect(checkSummary('budget 5 divines', user)).toEqual({ ok: true })
    expect(checkSummary('level 9', user)).toEqual(digit(['9']))
    expect(checkSummary('level 9', { allowedNumbers: ['90'] })).toEqual(
      digit(['9']),
    )
  })

  test('rejects a number that only a tool result held', () => {
    expect(
      checkSummary('divine = 150 chaos', { allowedNumbers: ['5'] }),
    ).toEqual(digit(['150']))
  })

  test('lists each offending number once, in order', () => {
    expect(checkSummary('82 then 3 then 82')).toEqual(digit(['82', '3']))
  })

  test('masks a known id, and only one of 4 characters or more', () => {
    expect(
      checkSummary('IncreasedLife1', { knownIds: ['IncreasedLife1'] }),
    ).toEqual({ ok: true })
    expect(checkSummary('IncreasedLife1')).toEqual(digit(['1']))
    expect(checkSummary('a1b', { knownIds: ['a1b'] })).toEqual(digit(['1']))
  })

  test('masks a known id only as a whole token', () => {
    expect(
      checkSummary('xIncreasedLife12', { knownIds: ['IncreasedLife1'] }),
    ).toMatchObject({ ok: false })
  })
})
