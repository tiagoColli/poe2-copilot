import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { createDb, type Db, type DbHandle } from './client.ts'
import { migrateDatabase } from './migrate.ts'
import {
  addInvite,
  deleteUserAndInvite,
  isInvited,
  listInvites,
  removeInvite,
} from './invites.ts'
import { invites, sessions, users } from './schema/index.ts'
import {
  createScratchDatabase,
  DROP_DATABASE_MS,
  type ScratchDatabase,
} from './test-scratch-db.ts'
import { withRollback } from './testing.ts'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let scratch: ScratchDatabase | undefined
let handle: DbHandle
let db: Db

beforeAll(async () => {
  scratch = await createScratchDatabase()
  await migrateDatabase(scratch.url)
  handle = createDb(scratch.url)
  db = handle.db
})

afterAll(async () => {
  try {
    await (handle as DbHandle | undefined)?.close()
  } finally {
    await scratch?.drop()
  }
}, DROP_DATABASE_MS)

async function addUser(tx: Db, email: string) {
  const [user] = await tx
    .insert(users)
    .values({ name: 'Test', email })
    .returning()
  if (!user) throw new Error('no user')
  return user
}

describe('addInvite', () => {
  test('lowercases and trims the email and records the inviter', async () => {
    await withRollback(db, async tx => {
      const admin = await addUser(tx, 'admin@example.com')
      const { invite, created } = await addInvite(tx, {
        email: '  Ana@X.com ',
        invitedByUserId: admin.id,
      })
      expect(created).toBe(true)
      expect(invite.email).toBe('ana@x.com')
      expect(invite.invitedByUserId).toBe(admin.id)
    })
  })

  test('is idempotent: the same email returns the first invite', async () => {
    await withRollback(db, async tx => {
      const first = await addInvite(tx, { email: 'ana@x.com' })
      const second = await addInvite(tx, { email: 'ANA@x.com' })
      expect(second.created).toBe(false)
      expect(second.invite.id).toBe(first.invite.id)
      expect(await listInvites(tx)).toHaveLength(1)
    })
  })
})

describe('removeInvite and isInvited', () => {
  test('removeInvite says whether a row went', async () => {
    await withRollback(db, async tx => {
      const { invite } = await addInvite(tx, { email: 'ana@x.com' })
      expect(await removeInvite(tx, invite.id)).toBe(true)
      expect(await removeInvite(tx, invite.id)).toBe(false)
    })
  })

  test('isInvited is case-insensitive', async () => {
    await withRollback(db, async tx => {
      await addInvite(tx, { email: 'ana@x.com' })
      expect(await isInvited(tx, 'ANA@X.COM')).toBe(true)
      expect(await isInvited(tx, 'bob@x.com')).toBe(false)
    })
  })
})

describe('listInvites', () => {
  test('lists newest first and breaks ties by id, descending', async () => {
    await withRollback(db, async tx => {
      for (const name of ['a', 'b', 'c']) {
        await tx.insert(invites).values({ email: `${name}@x.com` })
      }
      await tx.update(invites).set({ createdAt: sql`now()` })
      const rows = await listInvites(tx)
      const ids = rows.map(row => row.id)
      expect(ids).toEqual([...ids].sort().reverse())
      const [older] = await tx
        .insert(invites)
        .values({ email: 'old@x.com', createdAt: new Date('2020-01-01') })
        .returning()
      expect((await listInvites(tx)).at(-1)?.id).toBe(older?.id)
    })
  })
})

describe('deleteUserAndInvite', () => {
  test('removes the invite, the user and the user sessions', async () => {
    await withRollback(db, async tx => {
      const user = await addUser(tx, 'ana@x.com')
      await addInvite(tx, { email: 'ana@x.com' })
      await tx.insert(sessions).values({
        token: 't',
        userId: user.id,
        expiresAt: new Date('2030-01-01'),
      })
      expect(await deleteUserAndInvite(tx, 'Ana@X.com')).toEqual({
        invite: true,
        user: true,
      })
      expect(
        await tx.select().from(users).where(eq(users.id, user.id)),
      ).toEqual([])
      expect(await tx.select().from(sessions)).toEqual([])
      expect(await isInvited(tx, 'ana@x.com')).toBe(false)
    })
  })

  test('a failure in the second statement leaves both rows', async () => {
    await withRollback(db, async tx => {
      await addUser(tx, 'ana@x.com')
      await addInvite(tx, { email: 'ana@x.com' })
      await tx.execute(
        sql`create function pg_temp.block_user_delete() returns trigger language plpgsql as $$ begin raise exception 'blocked'; end $$`,
      )
      await tx.execute(
        sql`create trigger block_user_delete before delete on users for each row execute function pg_temp.block_user_delete()`,
      )
      await expect(
        tx.transaction(async inner => {
          await deleteUserAndInvite(inner, 'ana@x.com')
        }),
      ).rejects.toThrow()
      expect(await isInvited(tx, 'ana@x.com')).toBe(true)
      expect(await tx.select().from(users)).toHaveLength(1)
    })
  })

  test('called inside a transaction, an outer rollback brings both rows back', async () => {
    await addUser(db, 'keep@x.com')
    await addInvite(db, { email: 'keep@x.com' })
    await db
      .transaction(async outer => {
        await outer.transaction(async inner => {
          await deleteUserAndInvite(inner, 'keep@x.com')
        })
        expect(await isInvited(outer, 'keep@x.com')).toBe(false)
        outer.rollback()
      })
      .catch(() => undefined)
    expect(await isInvited(db, 'keep@x.com')).toBe(true)
    expect(
      await db.select().from(users).where(eq(users.email, 'keep@x.com')),
    ).toHaveLength(1)
    await deleteUserAndInvite(db, 'keep@x.com')
  })
})
