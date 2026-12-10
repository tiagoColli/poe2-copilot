const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 60 * 60],
  ['month', 30 * 24 * 60 * 60],
  ['day', 24 * 60 * 60],
  ['hour', 60 * 60],
  ['minute', 60],
]

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'always' })

/** The largest whole unit, floored; under a minute and any future time read "just now". */
export function formatAge(time: string, now: number): string {
  const seconds = Math.floor((now - new Date(time).getTime()) / 1000)
  if (!Number.isFinite(seconds) || seconds < 60) return 'just now'
  for (const [unit, size] of UNITS) {
    if (seconds >= size)
      return relative.format(-Math.floor(seconds / size), unit)
  }
  return 'just now'
}
