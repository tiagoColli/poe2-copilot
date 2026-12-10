import {
  createDb,
  migrateDatabase,
  users,
  type Db,
  type DbHandle,
} from '@poe2/db'
import {
  createScratchDatabase,
  DROP_DATABASE_MS,
  type ScratchDatabase,
} from '@poe2/db/testing'
import { afterAll, beforeAll, vi } from 'vitest'
import type { ApiUser } from './api.ts'

/** A migrated scratch database for one integration test file. */
export function useChatDb(): () => Db {
  vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
  let scratch: ScratchDatabase | undefined
  let handle: DbHandle | undefined
  beforeAll(async () => {
    scratch = await createScratchDatabase()
    await migrateDatabase(scratch.url)
    handle = createDb(scratch.url)
  })
  afterAll(async () => {
    try {
      await handle?.close()
    } finally {
      await scratch?.drop()
    }
  }, DROP_DATABASE_MS)
  return () => {
    if (handle === undefined) throw new Error('the database is not ready')
    return handle.db
  }
}

/** Inserts a user row and returns who the session would hold. */
export async function addChatUser(
  db: Db,
  role: ApiUser['role'] = 'member',
): Promise<ApiUser> {
  const [row] = await db
    .insert(users)
    .values({
      name: 'Test',
      email: `${crypto.randomUUID()}@example.com`,
      role,
    })
    .returning({ id: users.id })
  if (row === undefined) throw new Error('the insert returned no row')
  return { id: row.id, role }
}
