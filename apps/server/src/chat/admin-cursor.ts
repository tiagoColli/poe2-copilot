import { isCursorTime, type AdminAfter } from '@poe2/db/chat'
import { z } from 'zod'
import { ApiError } from './api.ts'

const cursorSchema = z.strictObject({
  at: z.string().refine(isCursorTime),
  id: z.uuid(),
})

/** An opaque cursor: the time and id of the last row of a page, base64url. */
export function encodeCursor(after: AdminAfter): string {
  return Buffer.from(JSON.stringify(after), 'utf8').toString('base64url')
}

/** The cursor a client sends back; anything that is not one is a 400. */
export function decodeCursor(cursor: string): AdminAfter {
  try {
    const json = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as unknown
    const parsed = cursorSchema.safeParse(json)
    if (parsed.success) return parsed.data
  } catch {
    // falls through to the refusal
  }
  throw new ApiError(400, 'invalid_cursor')
}

const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().min(1).max(500).optional(),
  userId: z.uuid().optional(),
})

/** `limit`, `cursor` and `userId` from the query string; a bad one is a 400. */
export function pageParams(url: URL): {
  limit: number | undefined
  after: AdminAfter | undefined
  userId: string | undefined
} {
  const parsed = pageQuery.safeParse(Object.fromEntries(url.searchParams))
  if (!parsed.success) throw new ApiError(400, 'invalid_request')
  return {
    limit: parsed.data.limit,
    after:
      parsed.data.cursor === undefined
        ? undefined
        : decodeCursor(parsed.data.cursor),
    userId: parsed.data.userId,
  }
}
