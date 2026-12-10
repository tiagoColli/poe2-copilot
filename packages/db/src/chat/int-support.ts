import { afterAll, beforeAll, vi } from 'vitest'
import { createDb, type Db, type DbHandle } from '../client.ts'
import { migrateDatabase } from '../migrate.ts'
import { users, type UserRole } from '../schema/index.ts'
import {
  createScratchDatabase,
  DROP_DATABASE_MS,
  type ScratchDatabase,
} from '../test-scratch-db.ts'
import { first } from './test-support.ts'

/** A migrated scratch database for one test file. */
export function useScratchDb(): () => Db {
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

export async function addUser(db: Db, role: UserRole = 'member') {
  return first(
    await db
      .insert(users)
      .values({
        name: 'Test',
        email: `${crypto.randomUUID()}@example.com`,
        role,
      })
      .returning(),
  )
}

export function text(value: string) {
  return [{ type: 'text', text: value }]
}
