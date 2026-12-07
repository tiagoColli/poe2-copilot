import { describe, expect, test } from 'vitest'
import * as core from './index.ts'
import { isHardcoreLeague, leagueDay, leagueDayOfDate } from './index.ts'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const start = new Date('2026-09-04T20:00:00Z')
const after = (ms: number): Date => new Date(start.getTime() + ms)

describe('leagueDay', () => {
  test('the start instant is day 1 and day 2 begins 24 h later', () => {
    expect(leagueDay(start, start)).toBe(1)
    expect(leagueDay(start, after(DAY - 1))).toBe(1)
    expect(leagueDay(start, after(DAY))).toBe(2)
  })

  test('is null before the start', () => {
    expect(leagueDay(start, after(-1))).toBeNull()
  })

  test('is null without a start', () => {
    expect(leagueDay(null, start)).toBeNull()
  })

  test('counts 24 h windows over a long league', () => {
    expect(leagueDay(start, after(100 * DAY))).toBe(101)
    expect(
      leagueDay(
        new Date('2026-05-29T00:00:00Z'),
        new Date('2026-12-10T23:59:00Z'),
      ),
    ).toBe(196)
  })

  test('an invalid date in either argument is a RangeError', () => {
    expect(() => leagueDay(start, new Date(Number.NaN))).toThrow(RangeError)
    expect(() => leagueDay(new Date(Number.NaN), start)).toThrow(RangeError)
    expect(() => leagueDay(null, new Date(Number.NaN))).toThrow(RangeError)
  })

  test('leagueDay and leagueDayOfDate are exported from @poe2/core', () => {
    expect(core).toMatchObject({
      leagueDay,
      leagueDayOfDate,
      isHardcoreLeague,
      POE2_REALM: 'poe2',
    })
    expect(typeof core.leagueDay).toBe('function')
    expect(typeof core.leagueDayOfDate).toBe('function')
    expect(typeof core.isHardcoreLeague).toBe('function')
  })
})

describe('leagueDayOfDate', () => {
  test("a date's day is the day at 12:00 UTC", () => {
    expect(leagueDayOfDate(start, '2026-09-04')).toBeNull()
    expect(leagueDayOfDate(start, '2026-09-05')).toBe(1)
    expect(leagueDayOfDate(start, '2026-09-06')).toBe(2)
    expect(
      leagueDayOfDate(new Date('2026-05-29T00:00:00Z'), '2026-05-29'),
    ).toBe(1)
  })

  test('a start at exactly 12:00 UTC is day 1 on its date, 1 ms later it is not', () => {
    expect(
      leagueDayOfDate(new Date('2026-12-11T12:00:00.000Z'), '2026-12-11'),
    ).toBe(1)
    expect(
      leagueDayOfDate(new Date('2026-12-11T12:00:00.001Z'), '2026-12-11'),
    ).toBeNull()
  })

  test.each(['2026-02-30', '2026-9-5', '', '2026-09-05T00:00Z', '2026-13-01'])(
    '"%s" is a RangeError',
    date => {
      expect(() => leagueDayOfDate(start, date)).toThrow(RangeError)
    },
  )

  test('is null without a start', () => {
    expect(leagueDayOfDate(null, '2026-09-05')).toBeNull()
  })

  test('the day before the start date is null', () => {
    expect(leagueDayOfDate(start, '2026-09-03')).toBeNull()
  })

  test('consecutive dates give consecutive days, no gap or repeat', () => {
    expect(
      ['2026-09-05', '2026-09-06', '2026-09-07'].map(date =>
        leagueDayOfDate(start, date),
      ),
    ).toEqual([1, 2, 3])
  })
})

describe('isHardcoreLeague', () => {
  test.each([
    ['HC Forbidden Rites', true],
    ['Hardcore', true],
    ['Standard', false],
    ['Forbidden Rites', false],
    ['Hardcore Settlers', false],
    ['HCX', false],
    ['hc forbidden rites', false],
    ['Runes of HC', false],
  ])('%s → %s', (name, hardcore) => {
    expect(isHardcoreLeague(name)).toBe(hardcore)
  })
})
