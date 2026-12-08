import { z } from 'zod'

/** `YYYY-MM-DD` (00:00 UTC) or an ISO time with seconds and `Z` or an offset. */
export const manualDate = z.union([
  z.iso.date(),
  z.iso.datetime({ offset: true }),
])

export function toInstant(text: string): Date {
  return new Date(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00Z` : text)
}
