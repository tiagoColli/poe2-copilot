import { loadDatabaseConfig, loadEnvFile } from '@poe2/core'
import { leagues, users } from '@poe2/db'
import { createUserData } from '@poe2/db/chat'
import { createTestDb, withLeaguesRollback } from '@poe2/db/testing'
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest'
import { ToolError } from './define.ts'
import { memorySave } from './memory-save.ts'
import { testToolContext } from './test-context.ts'

vi.setConfig({ testTimeout: 30_000 })

loadEnvFile(process.env)
const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

const created: string[] = []

afterAll(async () => {
  await handle.close()
})

afterEach(async () => {
  for (const id of created.splice(0)) {
    await db.execute(`delete from users where id = '${id}'`)
  }
})

async function user() {
  const [row] = await db
    .insert(users)
    .values({ name: 'Test', email: `${crypto.randomUUID()}@example.com` })
    .returning()
  if (row === undefined) throw new Error('no user')
  created.push(row.id)
  return row
}

function context(
  userId: string,
  extra: Parameters<typeof testToolContext>[0] = {},
) {
  return testToolContext({
    db,
    user: { id: userId, role: 'member' },
    ...extra,
  })
}

describe('memory_save against the database', () => {
  test('stores the note for the context user with the league id', async () => {
    await withLeaguesRollback(db, async tx => {
      const [person] = await tx
        .insert(users)
        .values({ name: 'Test', email: `${crypto.randomUUID()}@example.com` })
        .returning()
      const id = person?.id ?? ''
      const name = `Dawn ${crypto.randomUUID()}`
      const [league] = await tx
        .insert(leagues)
        .values({ name, realm: 'poe2', active: true })
        .returning()
      const output = await memorySave.handler(
        { text: 'plays solo self-found', league: name },
        context(id, { db: tx }),
      )
      expect(output).toMatchObject({
        text: 'plays solo self-found',
        league: name,
        alreadySaved: false,
      })
      const rows = await createUserData(tx, { id }).memory.list()
      expect(rows).toHaveLength(1)
      expect(rows[0]?.leagueId).toBe(league?.id)
    })
  })

  test('stores a null conversation when the context has none', async () => {
    const { id } = await user()
    await memorySave.handler({ text: 'prefers melee' }, context(id))
    const [row] = await createUserData(db, { id }).memory.list()
    expect(row?.conversationId).toBeNull()
  })

  test('an unknown league is refused and nothing is stored', async () => {
    const { id } = await user()
    await expect(
      memorySave.handler({ text: 'x', league: 'Nonexistent' }, context(id)),
    ).rejects.toBeInstanceOf(ToolError)
    expect(await createUserData(db, { id }).memory.list()).toEqual([])
  })

  test('refuses a save at the limit with a message that names the limit', async () => {
    const { id } = await user()
    const ctx = context(id, { settings: { memoryMaxEntries: 3 } })
    for (const text of ['a', 'b', 'c']) {
      await memorySave.handler({ text }, ctx)
    }
    await expect(memorySave.handler({ text: 'd' }, ctx)).rejects.toThrow(/3/)
  })

  test('a runtime without settings applies the default limit, never none', async () => {
    const { id } = await user()
    for (let n = 0; n < 20; n += 1) {
      await memorySave.handler({ text: `note ${String(n)}` }, context(id))
    }
    await expect(
      memorySave.handler({ text: 'one more' }, context(id)),
    ).rejects.toThrow(/20/)
  })

  test('a text already saved answers alreadySaved and uses no slot', async () => {
    const { id } = await user()
    const ctx = context(id, { settings: { memoryMaxEntries: 1 } })
    await memorySave.handler({ text: 'a' }, ctx)
    const again = await memorySave.handler({ text: 'a' }, ctx)
    expect(again.alreadySaved).toBe(true)
  })

  test('a full list of one user does not block another user', async () => {
    const a = await user()
    const b = await user()
    const settings = { memoryMaxEntries: 1 }
    await memorySave.handler({ text: 'a' }, context(a.id, { settings }))
    await expect(
      memorySave.handler({ text: 'b' }, context(b.id, { settings })),
    ).resolves.toBeTruthy()
  })
})
