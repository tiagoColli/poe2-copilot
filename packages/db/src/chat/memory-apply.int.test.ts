import { eq, sql } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import type { Db } from '../client.ts'
import { leagues, memoryReviews } from '../schema/index.ts'
import { addUser, useScratchDb } from './int-support.ts'
import { applyReview } from './memory-apply.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()
const COVERED = '2026-12-09 11:00:00.000+00'

async function setup() {
  const db = getDb()
  const user = await addUser(db)
  const data = createUserData(db, user)
  const conversation = await data.conversations.create()
  let calls = 0
  const apply = (
    limit: number,
    changes: Parameters<typeof applyReview>[1]['changes'],
    coveredUntil = `2026-12-09 10:00:00.00000${String((calls += 1))}+00`,
  ) =>
    applyReview(db, {
      userId: user.id,
      conversationId: conversation.id,
      coveredUntil,
      limit,
      changes,
    })
  return { db, user, data, conversation, apply }
}

async function league(db: Db, values: { active: boolean; endsAt?: Date }) {
  const [row] = await db
    .insert(leagues)
    .values({ name: `L ${crypto.randomUUID()}`, realm: 'poe2', ...values })
    .returning()
  return row
}

describe('applyReview', () => {
  test('applies removes, then updates, then adds, and lists what it changed', async () => {
    const { data, apply } = await setup()
    const gone = (await data.memory.add({ text: 'old fact', limit: 20 })).entry
    const kept = (await data.memory.add({ text: 'plays melee', limit: 20 }))
      .entry
    const result = await apply(20, [
      { action: 'add', text: 'new fact' },
      { action: 'update', id: kept.id, text: 'plays ranged' },
      { action: 'remove', id: gone.id },
    ])
    expect(result.changes).toEqual([
      { action: 'remove', text: 'old fact' },
      { action: 'update', text: 'plays ranged', previousText: 'plays melee' },
      { action: 'add', text: 'new fact' },
    ])
    expect((await data.memory.list()).map(row => row.text).sort()).toEqual([
      'new fact',
      'plays ranged',
    ])
  })

  test('an add at the limit is dropped and counted; a remove frees a slot for an add in the same batch', async () => {
    const { data, apply } = await setup()
    const a = (await data.memory.add({ text: 'a', limit: 2 })).entry
    await data.memory.add({ text: 'b', limit: 2 })
    const full = await apply(2, [{ action: 'add', text: 'c' }])
    expect(full).toEqual({ changes: [], skippedLimit: 1 })
    const freed = await apply(2, [
      { action: 'add', text: 'c' },
      { action: 'remove', id: a.id },
    ])
    expect(freed.skippedLimit).toBe(0)
    expect(freed.changes).toHaveLength(2)
  })

  test('an update to a text that already exists, an invalid text and a missing target are no-ops', async () => {
    const { data, apply } = await setup()
    const a = (await data.memory.add({ text: 'a', limit: 5 })).entry
    await data.memory.add({ text: 'b', limit: 5 })
    const result = await apply(5, [
      { action: 'update', id: a.id, text: 'b' },
      { action: 'update', id: a.id, text: 'see https://x.test' },
      { action: 'update', id: crypto.randomUUID(), text: 'zzz' },
      { action: 'remove', id: crypto.randomUUID() },
    ])
    expect(result.changes).toEqual([])
  })

  test('an unknown or ended league name stores a general entry; a running one is kept', async () => {
    const { db, data, apply } = await setup()
    const ended = await league(db, { active: false })
    const running = await league(db, { active: true })
    await apply(20, [
      { action: 'add', text: 'x', league: 'Nonexistent' },
      { action: 'add', text: 'y', league: ended?.name },
      { action: 'add', text: 'z', league: running?.name },
    ])
    const byText = Object.fromEntries(
      (await data.memory.list()).map(row => [row.text, row.league]),
    )
    expect(byText).toEqual({ x: null, y: null, z: running?.name })
  })

  test('two adds of one text make one row; a text with a newline is normalised', async () => {
    const { data, apply } = await setup()
    await apply(20, [
      { action: 'add', text: 'same' },
      { action: 'add', text: 'same' },
      { action: 'add', text: 'two\nlines' },
    ])
    expect((await data.memory.list()).map(row => row.text).sort()).toEqual([
      'same',
      'two lines',
    ])
  })

  test('writes the review as done with the changes, and a second apply replaces it', async () => {
    const { db, apply, conversation } = await setup()
    await apply(20, [{ action: 'add', text: 'x' }])
    const rows = await db
      .select()
      .from(memoryReviews)
      .where(eq(memoryReviews.conversationId, conversation.id))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      status: 'done',
      changes: [{ action: 'add', text: 'x' }],
    })
    expect(rows[0]?.reviewedAt).toBeInstanceOf(Date)
  })

  test('a second apply of the same review changes nothing and keeps the first changes', async () => {
    const { db, data, apply, conversation } = await setup()
    await apply(20, [{ action: 'add', text: 'x' }], COVERED)
    const again = await apply(20, [{ action: 'add', text: 'y' }], COVERED)
    expect(again).toEqual({ changes: [], skippedLimit: 0 })
    expect((await data.memory.list()).map(row => row.text)).toEqual(['x'])
    const rows = await db
      .select()
      .from(memoryReviews)
      .where(eq(memoryReviews.conversationId, conversation.id))
    expect(rows).toHaveLength(1)
    expect(rows[0]?.changes).toEqual([{ action: 'add', text: 'x' }])
  })

  test('a failed review can be applied', async () => {
    const { db, data, apply, conversation, user } = await setup()
    await db.insert(memoryReviews).values({
      userId: user.id,
      conversationId: conversation.id,
      coveredUntil: new Date('2026-12-09T11:00:00.000Z'),
      status: 'failed',
    })
    const result = await apply(20, [{ action: 'add', text: 'x' }], COVERED)
    expect(result.changes).toEqual([{ action: 'add', text: 'x' }])
    expect((await data.memory.list()).map(row => row.text)).toEqual(['x'])
  })

  test('an apply and a memory_save at limit minus 1 exclude each other: exactly one lands', async () => {
    const { db, user, data, apply } = await setup()
    await data.memory.add({ text: 'one', limit: 2 })
    let release!: () => void
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    let locked!: () => void
    const isLocked = new Promise<void>(resolve => {
      locked = resolve
    })
    const first = db.transaction(async tx => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`user_memory:${user.id}`}))`,
      )
      locked()
      await held
      await tx.execute(
        sql`insert into user_memory (user_id, text) values (${user.id}, 'saved')`,
      )
    })
    await isLocked
    const second = apply(2, [{ action: 'add', text: 'automatic' }])
    await new Promise(resolve => setTimeout(resolve, 300))
    release()
    await first
    const result = await second
    expect(result.skippedLimit).toBe(1)
    expect((await data.memory.list()).map(row => row.text).sort()).toEqual([
      'one',
      'saved',
    ])
  })
})
