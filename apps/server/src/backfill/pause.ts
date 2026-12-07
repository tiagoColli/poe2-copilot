const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const PAUSE_FROM = 23 * 60 * MINUTE + 50 * MINUTE
const PAUSE_UNTIL = 40 * MINUTE

/**
 * How long a unique history request waits: from 23:50 to 00:40 UTC, the time
 * left to 00:40, so a response cached across 00:00 UTC is never stored.
 */
export function midnightPauseMs(nowMs: number): number {
  const ofDay = ((nowMs % DAY) + DAY) % DAY
  if (ofDay >= PAUSE_FROM) return DAY - ofDay + PAUSE_UNTIL
  if (ofDay < PAUSE_UNTIL) return PAUSE_UNTIL - ofDay
  return 0
}

/** Whether `fetchedAt` falls on the same UTC day as `nowMs`. */
export function sameUtcDay(fetchedAt: Date, nowMs: number): boolean {
  return Math.floor(fetchedAt.getTime() / DAY) === Math.floor(nowMs / DAY)
}
