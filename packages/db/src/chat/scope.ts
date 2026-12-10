import { eq, type AnyColumn, type SQL } from 'drizzle-orm'

/** The condition every query of the user layer carries, so none can leave it out. */
export function scoped(column: AnyColumn, userId: string): SQL {
  return eq(column, userId)
}

export type UserRef = { id: string }

export class ForbiddenError extends Error {
  override name = 'ForbiddenError'
}
