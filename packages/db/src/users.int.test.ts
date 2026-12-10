import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { createDb, type Db, type DbHandle } from './client.ts'
import { migrateDatabase } from './migrate.ts'
import { users } from './schema/index.ts'
import {
  createScratchDatabase,
  DROP_DATABASE_MS,
  type ScratchDatabase,
} from './test-scratch-db.ts'
import { withRollback } from './testing.ts'
import { LastAdminError, setUserRole } from './users.ts'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let scratch: ScratchDatabase | undefined
let handle: DbHandle

beforeAll(async () => {
  scratch = await createScratchDatabase()
  await migrateDatabase(scratch.url)
  handle = createDb(scratch.url)
})

afterAll(async () => {
  try {
    await (handle as DbHandle | undefined)?.close()
  } finally {
    await scratch?.drop()
  }
}, DROP_DATABASE_MS)

async function addUser(tx: Db, email: string, role: 'admin' | 'member') {
  const [user] = await tx
    .insert(users)
    .values({ name: email, email, role })
    .returning()
  if (!user) throw new Error('no user')
  return user
}

describe('setUserRole', () => {
  test('returns the updated user, or undefined for an unknown id', async () => {
    await withRollback(handle.db, async tx => {
      const member = await addUser(tx, 'm@x.com', 'member')
      expect((await setUserRole(tx, member.id, 'admin'))?.role).toBe('admin')
      expect(
        await setUserRole(tx, '019e0000-0000-7000-8000-000000000000', 'admin'),
      ).toBeUndefined()
    })
  })

  test('promoting is never refused', async () => {
    await withRollback(handle.db, async tx => {
      const member = await addUser(tx, 'm@x.com', 'member')
      expect((await setUserRole(tx, member.id, 'admin'))?.role).toBe('admin')
    })
  })

  test('demoting the only admin is refused and nothing changes', async () => {
    await withRollback(handle.db, async tx => {
      const admin = await addUser(tx, 'a@x.com', 'admin')
      await expect(setUserRole(tx, admin.id, 'member')).rejects.toBeInstanceOf(
        LastAdminError,
      )
      const [row] = await tx.select().from(users).where(eq(users.id, admin.id))
      expect(row?.role).toBe('admin')
    })
  })

  test('demoting one of two admins is allowed', async () => {
    await withRollback(handle.db, async tx => {
      const first = await addUser(tx, 'a@x.com', 'admin')
      await addUser(tx, 'b@x.com', 'admin')
      expect((await setUserRole(tx, first.id, 'member'))?.role).toBe('member')
    })
  })
})

describe('two admins demoting each other at once', () => {
  test('exactly one succeeds and one admin is left', async () => {
    const { db } = handle
    const a = await addUser(db, 'race-a@x.com', 'admin')
    const b = await addUser(db, 'race-b@x.com', 'admin')
    let release: () => void = () => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    let locked: () => void = () => undefined
    const firstHasLock = new Promise<void>(resolve => {
      locked = resolve
    })
    const first = db.transaction(async tx => {
      await setUserRole(tx, a.id, 'member')
      locked()
      await held
    })
    await firstHasLock
    const second = setUserRole(db, b.id, 'member')
    await new Promise(resolve => setTimeout(resolve, 300))
    release()
    const results = await Promise.allSettled([first, second])
    expect(results[0].status).toBe('fulfilled')
    expect(results[1]).toMatchObject({ status: 'rejected' })
    const remaining = await db
      .select()
      .from(users)
      .where(eq(users.role, 'admin'))
    expect(remaining.map(user => user.id)).toEqual([b.id])
  })
})
