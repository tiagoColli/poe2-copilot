import { createHash, timingSafeEqual } from 'node:crypto'

const BEARER = /^Bearer\s+(\S+)$/i

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

/**
 * True when `header` is `Bearer <token>` with the expected token (E0-13 AC7).
 * Both values are hashed first, so the comparison takes the same time for any
 * token length and reveals nothing about the token.
 */
export function isAuthorized(
  header: string | undefined,
  expected: string,
): boolean {
  const match = header === undefined ? null : BEARER.exec(header)
  const given = match?.[1]
  if (given === undefined) return false
  return timingSafeEqual(digest(given), digest(expected))
}
