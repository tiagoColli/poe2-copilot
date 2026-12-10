import type { Logger } from '@poe2/core'
import { eq, notInArray } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import { createAdminData } from './admin.ts'
import { invites, users } from '../schema/index.ts'
import { createSystemData } from './system.ts'
import {
  LastAdminDeleteError,
  SelfDeleteError,
  UserNotFoundError,
} from './errors.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import { ForbiddenError } from './scope.ts'
import { createUserData } from './user-data.ts'
import { userOwnedTables } from './user-tables.ts'

const getDb = useScratchDb()

/** Demotes every admin but these, so the last-admin rule is what is tested. */
async function onlyAdmins(ids: string[]) {
  await getDb()
    .update(users)
    .set({ role: 'member' })
    .where(notInArray(users.id, ids))
}

async function withChat(userId: string, email: string) {
  const db = getDb()
  const data = createUserData(db, { id: userId })
  const conversation = await data.conversations.create({ title: 't' })
  await data.messages.append({
    conversationId: conversation.id,
    role: 'user',
    parts: text('hi'),
  })
  await db.insert(invites).values({ email })
}

describe('deleteUser', () => {
  test('removes the user, their chat and their invite, and counts them', async () => {
    const db = getDb()
    const admin = await addUser(db, 'admin')
    await addUser(db, 'admin')
    const member = await addUser(db)
    await withChat(member.id, member.email)
    const done = await createAdminData(db, admin).deleteUser(member.id)
    expect(done.invite).toBe(true)
    expect(done.counts['conversations.user_id']).toBe(1)
    expect(
      await db.select().from(users).where(eq(users.id, member.id)),
    ).toEqual([])
    expect(
      await db.select().from(invites).where(eq(invites.email, member.email)),
    ).toEqual([])
  })

  test('deletes a user whose stored email is not lower case, and their invite', async () => {
    const db = getDb()
    const admin = await addUser(db, 'admin')
    await addUser(db, 'admin')
    const member = await addUser(db)
    const mixed = `Mixed.${crypto.randomUUID()}@Example.com`
    await db.update(users).set({ email: mixed }).where(eq(users.id, member.id))
    await db.insert(invites).values({ email: mixed.toLowerCase() })
    const done = await createAdminData(db, admin).deleteUser(member.id)
    expect(done.invite).toBe(true)
    expect(
      await db.select().from(users).where(eq(users.id, member.id)),
    ).toHaveLength(0)
  })

  test('refuses an unknown user, oneself, and the last admin', async () => {
    const db = getDb()
    const admin = await addUser(db, 'admin')
    const door = createAdminData(db, admin)
    await expect(door.deleteUser(crypto.randomUUID())).rejects.toBeInstanceOf(
      UserNotFoundError,
    )
    await expect(door.deleteUser(admin.id)).rejects.toBeInstanceOf(
      SelfDeleteError,
    )
    const other = await addUser(db, 'admin')
    await onlyAdmins([other.id])
    await expect(
      createSystemData(db).deleteUser(other.id),
    ).rejects.toBeInstanceOf(LastAdminDeleteError)
  })

  test('a member cannot build the admin door', async () => {
    const db = getDb()
    const member = await addUser(db)
    expect(() => createAdminData(db, member)).toThrow(ForbiddenError)
  })

  test('preview deletes nothing and the system door logs one line without the email', async () => {
    const db = getDb()
    await addUser(db, 'admin')
    const member = await addUser(db)
    await withChat(member.id, member.email)
    const system = createSystemData(db)
    const preview = await system.previewUserDeletion(member.id)
    expect(preview.counts['conversations.user_id']).toBe(1)
    const lines: unknown[][] = []
    const logger = {
      info: (...args: unknown[]) => lines.push(args),
    } as unknown as Logger
    await createSystemData(db, { logger }).deleteUser(member.id)
    expect(lines).toHaveLength(1)
    expect(JSON.stringify(lines)).not.toContain(member.email)
    expect(lines[0]?.[1]).toBe('user deleted')
  })

  test('two admins deleting each other at once leave one', async () => {
    const db = getDb()
    const a = await addUser(db, 'admin')
    const b = await addUser(db, 'admin')
    await onlyAdmins([a.id, b.id])
    const results = await Promise.allSettled([
      createAdminData(db, a).deleteUser(b.id),
      createAdminData(db, b).deleteUser(a.id),
    ])
    expect(results.filter(r => r.status === 'fulfilled').length).toBe(1)
  })
})

describe('userOwnedTables', () => {
  test('lists the chat tables with what the database does', async () => {
    const found = await userOwnedTables(getDb())
    expect(found).toContainEqual({
      table: 'conversations',
      column: 'user_id',
      onDelete: 'cascade',
    })
    expect(found).toContainEqual({
      table: 'model_calls',
      column: 'user_id',
      onDelete: 'set null',
    })
  })
})
