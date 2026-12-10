import { desc, eq } from 'drizzle-orm'
import type { Db } from './client.ts'
import { invites } from './schema/invites.ts'
import { users } from './schema/users.ts'

export type Invite = typeof invites.$inferSelect

/** Emails are compared as lowercase strings, never as people. */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase()
}

/** Adds the email to the invite list; an email already there is returned as is. */
export async function addInvite(
  db: Db,
  input: { email: string; invitedByUserId?: string | undefined },
): Promise<{ invite: Invite; created: boolean }> {
  const email = normaliseEmail(input.email)
  const [inserted] = await db
    .insert(invites)
    .values({ email, invitedByUserId: input.invitedByUserId ?? null })
    .onConflictDoNothing({ target: invites.email })
    .returning()
  if (inserted) return { invite: inserted, created: true }
  const [existing] = await db
    .select()
    .from(invites)
    .where(eq(invites.email, email))
  if (!existing) throw new Error('invite vanished between insert and read')
  return { invite: existing, created: false }
}

/** True when a row was removed. The person's own account is not touched. */
export async function removeInvite(db: Db, id: string): Promise<boolean> {
  const removed = await db
    .delete(invites)
    .where(eq(invites.id, id))
    .returning({ id: invites.id })
  return removed.length > 0
}

/** Newest first; invites made in one instant sort by id, descending. */
export async function listInvites(db: Db): Promise<Invite[]> {
  return db
    .select()
    .from(invites)
    .orderBy(desc(invites.createdAt), desc(invites.id))
}

export async function isInvited(db: Db, email: string): Promise<boolean> {
  const rows = await db
    .select({ id: invites.id })
    .from(invites)
    .where(eq(invites.email, normaliseEmail(email)))
    .limit(1)
  return rows.length > 0
}

/**
 * Removes a person: their invite and their account in one transaction (the
 * account's sessions and logins go with it). Removing only the invite leaves
 * the account working; removing only the user lets them sign in again.
 */
export async function deleteUserAndInvite(
  db: Db,
  email: string,
): Promise<{ invite: boolean; user: boolean }> {
  const address = normaliseEmail(email)
  return db.transaction(async tx => {
    const removedInvites = await tx
      .delete(invites)
      .where(eq(invites.email, address))
      .returning({ id: invites.id })
    const removedUsers = await tx
      .delete(users)
      .where(eq(users.email, address))
      .returning({ id: users.id })
    return { invite: removedInvites.length > 0, user: removedUsers.length > 0 }
  })
}
