import { describe, expect, test } from 'vitest'
import { checkSpend, formatReset, utcWindows } from './spend.ts'

const caps = { dailyCap: 1, monthlyCap: 10 }
const at = (iso: string) => new Date(iso)

describe('checkSpend', () => {
  test('under both caps is ok', () => {
    expect(
      checkSpend({
        spentToday: 0.99,
        spentMonth: 0.99,
        ...caps,
        now: at('2026-12-09T12:00:00Z'),
      }),
    ).toEqual({ ok: true })
  })

  test('at the daily cap is refused with the next UTC midnight', () => {
    const check = checkSpend({
      spentToday: 1,
      spentMonth: 1,
      ...caps,
      now: at('2026-12-09T12:00:00Z'),
    })
    expect(check).toMatchObject({ ok: false, scope: 'day' })
    expect(check.ok ? undefined : check.resetAt.toISOString()).toBe(
      '2026-12-10T00:00:00.000Z',
    )
    expect(check.ok ? '' : check.message).toBe(
      "You have used today's $1.00 limit. It resets at 10 Dec 2026, 00:00 UTC.",
    )
  })

  test('over the daily cap gives the day message', () => {
    expect(
      checkSpend({
        spentToday: 1.2,
        spentMonth: 4,
        ...caps,
        now: at('2026-12-09T12:00:00Z'),
      }),
    ).toMatchObject({ scope: 'day' })
  })

  test('at the monthly cap gives the month message and the first of next month', () => {
    const check = checkSpend({
      spentToday: 0.2,
      spentMonth: 10,
      ...caps,
      now: at('2026-06-15T12:00:00Z'),
    })
    expect(check.ok ? '' : check.message).toBe(
      "You have used this month's $10.00 limit. It resets at 1 Jul 2026, 00:00 UTC.",
    )
  })

  test('both over gives the month message', () => {
    expect(
      checkSpend({
        spentToday: 2,
        spentMonth: 12,
        ...caps,
        now: at('2026-12-09T12:00:00Z'),
      }),
    ).toMatchObject({ scope: 'month' })
  })

  test('yesterday is not today: 5 spent yesterday and 0.5 today is ok', () => {
    expect(
      checkSpend({
        spentToday: 0.5,
        spentMonth: 5.5,
        ...caps,
        now: at('2026-12-09T12:00:00Z'),
      }),
    ).toEqual({ ok: true })
  })

  test('a float sum just above the cap is rounded first and refused', () => {
    expect(
      checkSpend({
        spentToday: 0.30000000000000004,
        spentMonth: 0.3,
        dailyCap: 0.3,
        monthlyCap: 10,
        now: at('2026-12-09T12:00:00Z'),
      }),
    ).toMatchObject({ ok: false })
  })

  test('a month refusal at the last millisecond of the year says 1 Jan', () => {
    const check = checkSpend({
      spentToday: 0,
      spentMonth: 10,
      ...caps,
      now: at('2026-12-31T23:59:59.999Z'),
    })
    expect(check.ok ? '' : check.message).toContain('1 Jan 2027, 00:00 UTC')
  })
})

describe('utcWindows', () => {
  test('the last millisecond of the year resets day and month together', () => {
    const w = utcWindows(at('2026-12-31T23:59:59.999Z'))
    expect(w.dayReset.toISOString()).toBe('2027-01-01T00:00:00.000Z')
    expect(w.monthReset.toISOString()).toBe('2027-01-01T00:00:00.000Z')
  })

  test('the first instant of a month starts both windows at now', () => {
    const w = utcWindows(at('2026-12-01T00:00:00.000Z'))
    expect(w.dayStart.toISOString()).toBe('2026-12-01T00:00:00.000Z')
    expect(w.monthStart.toISOString()).toBe('2026-12-01T00:00:00.000Z')
  })

  test('a leap day resets on 1 March', () => {
    const w = utcWindows(at('2028-02-29T10:00:00Z'))
    expect(w.dayReset.toISOString()).toBe('2028-03-01T00:00:00.000Z')
    expect(w.monthReset.toISOString()).toBe('2028-03-01T00:00:00.000Z')
  })

  test('mid month', () => {
    expect(
      utcWindows(at('2026-06-15T12:00:00Z')).monthReset.toISOString(),
    ).toBe('2026-07-01T00:00:00.000Z')
  })
})

describe('formatReset', () => {
  test('writes day, month name, year and the UTC time', () => {
    expect(formatReset(at('2026-12-10T00:00:00Z'))).toBe(
      '10 Dec 2026, 00:00 UTC',
    )
  })
})
