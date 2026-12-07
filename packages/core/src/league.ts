export const POE2_REALM = 'poe2'

const DAY_MS = 24 * 60 * 60 * 1000
const calendarDate = /^(\d{4})-(\d{2})-(\d{2})$/

function timeOf(date: Date, what: string): number {
  const time = date.getTime()
  if (Number.isNaN(time)) {
    throw new RangeError(`${what} is an invalid date`)
  }
  return time
}

export function leagueDay(startsAt: Date | null, at: Date): number | null {
  const now = timeOf(at, 'at')
  if (startsAt === null) {
    return null
  }
  const start = timeOf(startsAt, 'startsAt')
  if (now < start) {
    return null
  }
  return Math.floor((now - start) / DAY_MS) + 1
}

function middayOf(date: string): Date {
  const match = calendarDate.exec(date)
  if (match === null) {
    throw new RangeError(`"${date}" is not a YYYY-MM-DD date`)
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const midday = new Date(Date.UTC(year, month - 1, day, 12))
  if (
    midday.getUTCFullYear() !== year ||
    midday.getUTCMonth() !== month - 1 ||
    midday.getUTCDate() !== day
  ) {
    throw new RangeError(`"${date}" is not a calendar date`)
  }
  return midday
}

export function leagueDayOfDate(
  startsAt: Date | null,
  date: string,
): number | null {
  return leagueDay(startsAt, middayOf(date))
}

export function isHardcoreLeague(name: string): boolean {
  return name === 'Hardcore' || name.startsWith('HC ')
}
