import type { Logger } from '@poe2/core'
import { eq, sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { normaliseEmail } from '../invites.ts'
import { invites } from '../schema/invites.ts'
import { users } from '../schema/users.ts'
import {
  LastAdminDeleteError,
  SelfDeleteError,
  UserNotFoundError,
} from './errors.ts'
import { userOwnedTables } from './user-tables.ts'

export type DeletionCounts = Record<string, number>

export type UserDeletion = {
  userId: string
  role: string
  /** Rows per `table.column` that go with the user or lose the reference. */
  counts: DeletionCounts
  invite: boolean
}

async function countRows(
  db: Db,
  userId: string,
): Promise<{ counts: DeletionCounts }> {
  const counts: DeletionCounts = {}
  for (const { table, column } of await userOwnedTables(db)) {
    const result = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from ${sql.identifier(table)} where ${sql.identifier(column)} = ${userId}`,
    )
    counts[`${table}.${column}`] = result.rows[0]?.n ?? 0
  }
  return { counts }
}

/** What deleting would remove, without removing it. */
export async function previewUserDeletion(
  db: Db,
  userId: string,
): Promise<{ email: string; role: string; counts: DeletionCounts }> {
  const [user] = await db.select().from(users).where(eq(users.id, userId))
  if (user === undefined) throw new UserNotFoundError()
  return {
    email: user.email,
    role: user.role,
    ...(await countRows(db, userId)),
  }
}

/**
 * Deletes a user, their data and their invite in one transaction. Refuses an
 * unknown user, the actor themselves, and the last admin (the admin rows are
 * locked, so two admins deleting each other serialise).
 */
export async function deleteUserWithData(
  db: Db,
  input: { userId: string; actorId?: string | undefined; logger?: Logger },
): Promise<UserDeletion> {
  const result = await db.transaction(async tx => {
    const admins = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.role, 'admin'))
      .for('update')
    const [user] = await tx
      .select()
      .from(users)
      .where(eq(users.id, input.userId))
      .for('update')
    if (user === undefined) throw new UserNotFoundError()
    if (input.actorId !== undefined && input.actorId === user.id) {
      throw new SelfDeleteError()
    }
    if (user.role === 'admin' && admins.length <= 1) {
      throw new LastAdminDeleteError()
    }
    const { counts } = await countRows(tx, user.id)
    const removedInvites = await tx
      .delete(invites)
      .where(eq(invites.email, normaliseEmail(user.email)))
      .returning({ id: invites.id })
    const removedUsers = await tx
      .delete(users)
      .where(eq(users.id, user.id))
      .returning({ id: users.id })
    if (removedUsers.length === 0) throw new UserNotFoundError()
    return {
      userId: user.id,
      role: user.role,
      counts,
      invite: removedInvites.length > 0,
    }
  })
  input.logger?.info(
    {
      userId: result.userId,
      actorId: input.actorId ?? null,
      counts: result.counts,
      invite: result.invite,
    },
    'user deleted',
  )
  return result
}
