import { eq, sql } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import type { Db } from '../client.ts'
import {
  conversations,
  leagues,
  memoryReviews,
  userMemory,
} from '../schema/index.ts'
import { first } from './test-support.ts'
import { addUser, useScratchDb } from './int-support.ts'
import { MemoryLimitError } from './memory.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

async function addLeague(
  db: Db,
  values: { active?: boolean; endsAt?: Date | null } = {},
) {
  return first(
    await db
      .insert(leagues)
      .values({
        name: `League ${crypto.randomUUID()}`,
        realm: 'poe2',
        active: values.active ?? true,
        endsAt: values.endsAt ?? null,
      })
      .returning(),
  )
}

async function setup() {
  const db = getDb()
  const user = await addUser(db)
  return { db, user, memory: createUserData(db, user).memory }
}

describe('the memory repository', () => {
  test('stores the user, text, conversation, league and creation time', async () => {
    const { db, user, memory } = await setup()
    const conversation = await createUserData(db, user).conversations.create()
    const league = await addLeague(db)
    const { entry, alreadySaved } = await memory.add({
      text: '  prefers   melee ',
      conversationId: conversation.id,
      leagueId: league.id,
      limit: 20,
    })
    expect(alreadySaved).toBe(false)
    expect(entry).toMatchObject({
      text: 'prefers melee',
      conversationId: conversation.id,
      leagueId: league.id,
      league: league.name,
      leagueEnded: false,
    })
    expect(entry.createdAt).toBeInstanceOf(Date)
    const [row] = await db
      .select()
      .from(userMemory)
      .where(eq(userMemory.id, entry.id))
    expect(row?.userId).toBe(user.id)
  })

  test('lists newest first and orders entries tied on creation time by id descending', async () => {
    const { db, user, memory } = await setup()
    const at = new Date('2026-01-01T00:00:00Z')
    await db.insert(userMemory).values(
      ['a', 'b', 'c'].map(text => ({
        userId: user.id,
        text,
        createdAt: at,
      })),
    )
    const listed = await memory.list()
    expect(listed.map(row => row.id)).toEqual(
      [...listed.map(row => row.id)].sort().reverse(),
    )
    expect(listed).toHaveLength(3)
  })

  test('refuses an add at the limit with MemoryLimitError and stores nothing', async () => {
    const { memory } = await setup()
    await memory.add({ text: 'one', limit: 2 })
    await memory.add({ text: 'two', limit: 2 })
    const refused = memory.add({ text: 'three', limit: 2 })
    await expect(refused).rejects.toBeInstanceOf(MemoryLimitError)
    await expect(refused).rejects.toThrow(/2/)
    expect(await memory.count()).toBe(2)
  })

  test('returns the existing row for a text already saved and uses no slot', async () => {
    const { memory } = await setup()
    const first = await memory.add({ text: 'one', limit: 1 })
    const again = await memory.add({ text: ' one ', limit: 1 })
    expect(again.alreadySaved).toBe(true)
    expect(again.entry.id).toBe(first.entry.id)
    expect(await memory.count()).toBe(1)
  })

  test('keeps two spellings that differ by case as two entries', async () => {
    const { memory } = await setup()
    await memory.add({ text: 'Prefers melee', limit: 5 })
    await memory.add({ text: 'prefers melee', limit: 5 })
    expect(await memory.count()).toBe(2)
  })

  test('refuses text that breaks the format rules', async () => {
    const { memory } = await setup()
    await expect(
      memory.add({ text: 'see https://x.test', limit: 5 }),
    ).rejects.toThrow()
  })

  test('another user cannot list, remove or fill up this user memories', async () => {
    const { db, memory } = await setup()
    const other = createUserData(db, await addUser(db)).memory
    const saved = await memory.add({ text: 'mine', limit: 1 })
    expect(await other.list()).toEqual([])
    expect(await other.remove(saved.entry.id)).toBe(false)
    expect(await memory.count()).toBe(1)
  })

  test('a full list of one user does not block another user', async () => {
    const { db, memory } = await setup()
    await memory.add({ text: 'mine', limit: 1 })
    const other = createUserData(db, await addUser(db)).memory
    await expect(other.add({ text: 'theirs', limit: 1 })).resolves.toBeTruthy()
  })

  test('remove deletes the entry; a malformed or unknown id answers false', async () => {
    const { memory } = await setup()
    const saved = await memory.add({ text: 'mine', limit: 5 })
    expect(await memory.remove('not-an-id')).toBe(false)
    expect(await memory.remove(crypto.randomUUID())).toBe(false)
    expect(await memory.remove(saved.entry.id)).toBe(true)
    expect(await memory.list()).toEqual([])
  })

  test('sets the conversation to null when the conversation is deleted and keeps the entry', async () => {
    const { db, user, memory } = await setup()
    const conversation = await createUserData(db, user).conversations.create()
    await memory.add({
      text: 'mine',
      conversationId: conversation.id,
      limit: 5,
    })
    await db.delete(conversations).where(eq(conversations.id, conversation.id))
    const [entry] = await memory.list()
    expect(entry?.text).toBe('mine')
    expect(entry?.conversationId).toBeNull()
  })

  test('sets the league to null when the league row is deleted and lists the entry as general', async () => {
    const { db, memory } = await setup()
    const league = await addLeague(db)
    await memory.add({ text: 'mine', leagueId: league.id, limit: 5 })
    await db.delete(leagues).where(eq(leagues.id, league.id))
    const [entry] = await memory.list()
    expect(entry).toMatchObject({ league: null, leagueEnded: false })
  })

  test('marks an entry of an inactive league or one past its end as ended', async () => {
    const { db, memory } = await setup()
    const inactive = await addLeague(db, { active: false })
    const past = await addLeague(db, { endsAt: new Date(Date.now() - 1000) })
    const running = await addLeague(db)
    await memory.add({ text: 'a', leagueId: inactive.id, limit: 5 })
    await memory.add({ text: 'b', leagueId: past.id, limit: 5 })
    await memory.add({ text: 'c', leagueId: running.id, limit: 5 })
    const ended = Object.fromEntries(
      (await memory.list()).map(row => [row.text, row.leagueEnded]),
    )
    expect(ended).toEqual({ a: true, b: true, c: false })
  })

  test('an entry of an ended league counts toward the limit', async () => {
    const { db, memory } = await setup()
    const inactive = await addLeague(db, { active: false })
    await memory.add({ text: 'a', leagueId: inactive.id, limit: 1 })
    await expect(memory.add({ text: 'b', limit: 1 })).rejects.toBeInstanceOf(
      MemoryLimitError,
    )
  })
})

describe('listLoadable', () => {
  test('does not load an entry whose league has ended, and still lists it', async () => {
    const { db, memory } = await setup()
    const general = await memory.add({ text: 'general', limit: 20 })
    const running = await addLeague(db)
    const open = await addLeague(db, {
      endsAt: new Date(Date.now() + 86_400_000),
    })
    const inactive = await addLeague(db, { active: false })
    const past = await addLeague(db, { endsAt: new Date(Date.now() - 1000) })
    await memory.add({ text: 'running', leagueId: running.id, limit: 20 })
    await memory.add({ text: 'open', leagueId: open.id, limit: 20 })
    await memory.add({ text: 'inactive', leagueId: inactive.id, limit: 20 })
    await memory.add({ text: 'past', leagueId: past.id, limit: 20 })
    const loadable = (await memory.listLoadable()).map(row => row.text).sort()
    expect(loadable).toEqual(['general', 'open', 'running'])
    expect(await memory.list()).toHaveLength(5)
    expect(general.entry.text).toBe('general')
  })

  test('orders three entries tied on creation time by id descending', async () => {
    const { db, user, memory } = await setup()
    const at = new Date('2026-01-01T00:00:00Z')
    await db
      .insert(userMemory)
      .values(
        ['a', 'b', 'c'].map(text => ({ userId: user.id, text, createdAt: at })),
      )
    const ids = (await memory.listLoadable()).map(row => row.id)
    expect(ids).toEqual([...ids].sort().reverse())
  })
})

describe('remove blanks stored copies', () => {
  async function review(db: Db, userId: string, changes: unknown[]) {
    const conversation = await createUserData(db, {
      id: userId,
    }).conversations.create()
    await db.insert(memoryReviews).values({
      userId,
      conversationId: conversation.id,
      coveredUntil: new Date(),
      status: 'done',
      changes: changes as never,
    })
  }
  const stored = async (db: Db, userId: string) =>
    (
      await db
        .select()
        .from(memoryReviews)
        .where(eq(memoryReviews.userId, userId))
    ).flatMap(row => row.changes)

  test("replaces the deleted entry's text with [deleted] in text and previousText of that user's review changes and leaves the rest", async () => {
    const { db, user, memory } = await setup()
    const other = await addUser(db)
    const saved = await memory.add({ text: 'plays melee', limit: 5 })
    const changes = [
      { action: 'add', text: 'plays melee' },
      { action: 'update', text: 'plays ranged', previousText: 'plays melee' },
      { action: 'add', text: 'plays solo' },
    ]
    await review(db, user.id, changes)
    await review(db, other.id, changes)
    expect(await memory.remove(saved.entry.id)).toBe(true)
    expect(await stored(db, user.id)).toEqual([
      { action: 'add', text: '[deleted]' },
      { action: 'update', text: 'plays ranged', previousText: '[deleted]' },
      { action: 'add', text: 'plays solo' },
    ])
    expect(await stored(db, other.id)).toEqual(changes)
  })
})

describe('remove blanks stored session blocks', () => {
  test("replaces the text in the memory line and the noted line of the user's blocks, leaving other lines and other users", async () => {
    const { db, user, memory } = await setup()
    const other = await addUser(db)
    const saved = await memory.add({ text: 'plays melee', limit: 5 })
    const block = [
      'Memories:',
      '- plays melee',
      '- plays solo',
      'Noted after your last chat:',
      '- added: "plays melee"',
    ].join('\n')
    const own = await createUserData(db, user).conversations.create()
    const foreign = await createUserData(db, other).conversations.create()
    const idle = await createUserData(db, user).conversations.create()
    for (const id of [own.id, foreign.id]) {
      await db
        .update(conversations)
        .set({ sessionContext: { version: 1, text: block } })
        .where(eq(conversations.id, id))
    }
    await memory.remove(saved.entry.id)
    const read = async (id: string) =>
      (await db.select().from(conversations).where(eq(conversations.id, id)))[0]
    await expect(read(own.id)).resolves.toMatchObject({
      sessionContext: {
        version: 1,
        text: block.replaceAll('plays melee', '[deleted]'),
      },
    })
    expect((await read(foreign.id))?.sessionContext).toEqual({
      version: 1,
      text: block,
    })
    expect((await read(idle.id))?.sessionContext).toBeNull()
  })
})

describe('remove blanks the session block of report copies', () => {
  test("replaces the text in the user's report copies only", async () => {
    const { db, user, memory } = await setup()
    const other = await addUser(db)
    const saved = await memory.add({ text: 'plays melee', limit: 5 })
    const block = ['Memories:', '- plays melee', '- plays solo'].join('\n')
    const report = async (userId: string) => {
      const data = createUserData(db, { id: userId })
      const made = await data.conversations.create()
      const ask = await data.messages.append({
        conversationId: made.id,
        role: 'user',
        parts: [{ type: 'text', text: 'hi' }],
      })
      const answer = await data.messages.append({
        conversationId: made.id,
        parentId: ask?.message.id ?? '',
        role: 'assistant',
        parts: [{ type: 'text', text: 'hello' }],
        status: 'complete',
      })
      await db
        .update(conversations)
        .set({ sessionContext: { version: 1, text: block } })
        .where(eq(conversations.id, made.id))
      const created = await data.reports.create({
        messageId: answer?.message.id ?? '',
        conversationId: made.id,
      })
      return created?.report.id ?? ''
    }
    const own = await report(user.id)
    const foreign = await report(other.id)
    await memory.remove(saved.entry.id)
    const blockOf = async (id: string) =>
      (
        await db.execute<{ block: string }>(
          sql`select snapshot->>'sessionBlock' as block from message_reports where id = ${id}`,
        )
      ).rows[0]?.block
    expect(await blockOf(own)).toBe(block.replace('plays melee', '[deleted]'))
    expect(await blockOf(foreign)).toBe(block)
  })
})

describe('setSessionContext reconciles with the memory list', () => {
  test('a memory deleted after the block was built is blanked in the stored block', async () => {
    const { db, user, memory } = await setup()
    const data = createUserData(db, user)
    const saved = await memory.add({ text: 'plays melee', limit: 5 })
    await memory.add({ text: 'plays solo', limit: 5 })
    const block = ['Memories:', '- plays melee', '- plays solo'].join('\n')
    await memory.remove(saved.entry.id)
    const made = await data.conversations.create()
    const stored = await data.conversations.setSessionContext(
      made.id,
      { version: 1, text: block },
      ['plays melee', 'plays solo'],
    )
    expect(stored).toBe(true)
    const row = (
      await db.select().from(conversations).where(eq(conversations.id, made.id))
    )[0]
    expect(row?.sessionContext).toEqual({
      version: 1,
      text: block.replace('plays melee', '[deleted]'),
    })
  })
})
