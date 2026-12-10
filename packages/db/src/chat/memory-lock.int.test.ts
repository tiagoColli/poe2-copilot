import { sql } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import { useScratchDb, addUser } from './int-support.ts'
import { lockMemory, MemoryLimitError } from './memory.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

describe('the memory lock', () => {
  test('a transaction that holds the user lock makes a second add wait, then see the new count', async () => {
    const db = getDb()
    const user = await addUser(db)
    const memory = createUserData(db, user).memory
    await memory.add({ text: 'one', limit: 2 })

    let release!: () => void
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    let locked!: () => void
    const isLocked = new Promise<void>(resolve => {
      locked = resolve
    })

    const first = db.transaction(async tx => {
      await lockMemory(tx, user.id)
      locked()
      await held
      await tx.execute(
        sql`insert into user_memory (user_id, text) values (${user.id}, 'two')`,
      )
    })
    await isLocked

    let settled = false
    const second = memory.add({ text: 'three', limit: 2 }).finally(() => {
      settled = true
    })
    second.catch(() => undefined)
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(settled).toBe(false)

    release()
    await first
    await expect(second).rejects.toBeInstanceOf(MemoryLimitError)
    expect(await memory.count()).toBe(2)
  })

  test('holds an advisory lock inside the transaction', async () => {
    const db = getDb()
    const user = await addUser(db)
    await db.transaction(async tx => {
      await lockMemory(tx, user.id)
      const held = await tx.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()`,
      )
      expect(held.rows[0]?.n).toBeGreaterThan(0)
    })
  })
})
