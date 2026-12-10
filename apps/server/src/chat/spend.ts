const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

/** The current UTC day and month, and when each next starts. */
export type Windows = {
  dayStart: Date
  dayReset: Date
  monthStart: Date
  monthReset: Date
}

/** Days and months are UTC; the database time zone never matters. */
export function utcWindows(now: Date): Windows {
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth()
  const day = now.getUTCDate()
  return {
    dayStart: new Date(Date.UTC(year, month, day)),
    dayReset: new Date(Date.UTC(year, month, day + 1)),
    monthStart: new Date(Date.UTC(year, month, 1)),
    monthReset: new Date(Date.UTC(year, month + 1, 1)),
  }
}

/** `10 Dec 2026, 00:00 UTC` */
export function formatReset(at: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${String(at.getUTCDate())} ${MONTHS[at.getUTCMonth()] ?? ''} ${String(at.getUTCFullYear())}, ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())} UTC`
}

function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6
}

export type SpendCheck =
  | { ok: true }
  | { ok: false; scope: 'day' | 'month'; message: string; resetAt: Date }

/**
 * Whether a call may go ahead. A user at or over a cap is refused (a user at
 * exactly the cap has spent it all); both amounts are rounded to six decimals
 * first so float sums do not decide it. When both caps are over, the month's
 * message is the one shown: it resets later.
 */
export function checkSpend({
  spentToday,
  spentMonth,
  dailyCap,
  monthlyCap,
  now,
}: {
  spentToday: number
  spentMonth: number
  dailyCap: number
  monthlyCap: number
  now: Date
}): SpendCheck {
  const windows = utcWindows(now)
  if (round6(spentMonth) >= round6(monthlyCap)) {
    return {
      ok: false,
      scope: 'month',
      resetAt: windows.monthReset,
      message: `You have used this month's $${monthlyCap.toFixed(2)} limit. It resets at ${formatReset(windows.monthReset)}.`,
    }
  }
  if (round6(spentToday) >= round6(dailyCap)) {
    return {
      ok: false,
      scope: 'day',
      resetAt: windows.dayReset,
      message: `You have used today's $${dailyCap.toFixed(2)} limit. It resets at ${formatReset(windows.dayReset)}.`,
    }
  }
  return { ok: true }
}
