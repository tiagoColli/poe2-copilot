import { eq } from 'drizzle-orm'
import type { Db } from './client.ts'
import { users, type UserRole } from './schema/users.ts'

export type User = typeof users.$inferSelect

/** The change would leave the chat with no admin. */
export class LastAdminError extends Error {
  override name = 'LastAdminError'
  constructor() {
    super('the last admin cannot be demoted')
  }
}

/**
 * Sets a user's role and returns the updated user, or `undefined` when there
 * is none. Runs under a lock on the admin rows, so two admins demoting each
 * other at once serialise and the second is refused with `LastAdminError`.
 */
export async function setUserRole(
  db: Db,
  id: string,
  role: UserRole,
): Promise<User | undefined> {
  return db.transaction(async tx => {
    const admins = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.role, 'admin'))
      .for('update')
    const [only] = admins
    if (role !== 'admin' && admins.length === 1 && only?.id === id) {
      throw new LastAdminError()
    }
    const [updated] = await tx
      .update(users)
      .set({ role })
      .where(eq(users.id, id))
      .returning()
    return updated
  })
}
