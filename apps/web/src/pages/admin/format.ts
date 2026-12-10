const SMALL = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
})
const LARGE = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

/** Dollars: 4 decimals under $1 so small calls show, 2 from $1 up. */
export function formatUsd(amount: number): string {
  return Math.abs(amount) < 1 ? SMALL.format(amount) : LARGE.format(amount)
}

const WHEN = new Intl.DateTimeFormat('en-CA', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'UTC',
})

/** A time as `2026-12-09, 10:00 a.m.` in UTC. */
export function formatWhen(iso: string): string {
  return `${WHEN.format(new Date(iso))} UTC`
}
