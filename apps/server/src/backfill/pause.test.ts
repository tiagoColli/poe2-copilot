import { describe, expect, test } from 'vitest'
import { midnightPauseMs, sameUtcDay } from './pause.ts'

const MINUTE = 60_000
const at = (time: string, day = '2026-12-06') => Date.parse(`${day}T${time}Z`)

describe('midnightPauseMs', () => {
  test.each([
    ['12:00:00.000', 0],
    ['23:49:59.999', 0],
    ['23:50:00.000', 50 * MINUTE],
    ['23:59:59.999', 40 * MINUTE + 1],
    ['00:00:00.000', 40 * MINUTE],
    ['00:39:59.999', 1],
    ['00:40:00.000', 0],
  ])('at %s UTC waits %i ms', (time, expected) => {
    expect(midnightPauseMs(at(time))).toBe(expected)
  })

  test('a pause at 23:55 on New Year’s Eve crosses into the next year', () => {
    const now = at('23:55:00.000', '2026-12-31')
    const wait = midnightPauseMs(now)
    expect(wait).toBe(45 * MINUTE)
    expect(new Date(now + wait).toISOString()).toBe('2027-01-01T00:40:00.000Z')
  })
})

describe('sameUtcDay', () => {
  test.each([
    [
      'fetched and checked at 00:41',
      at('00:41:00.000'),
      at('00:41:00.000'),
      true,
    ],
    [
      'built at 23:59:59.999, checked at 00:41:01 the next day',
      at('23:59:59.999', '2026-12-05'),
      at('00:41:01.000'),
      false,
    ],
    [
      'built at 00:00:00.000, checked at 00:35',
      at('00:00:00.000'),
      at('00:35:00.000'),
      true,
    ],
    [
      'a day-old stale copy checked at 12:00',
      at('12:00:00.000', '2026-12-05'),
      at('12:00:00.000'),
      false,
    ],
  ])('%s', (_name, fetchedAt, now, expected) => {
    expect(sameUtcDay(new Date(fetchedAt), now)).toBe(expected)
  })
})
