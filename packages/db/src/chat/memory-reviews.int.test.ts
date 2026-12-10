import { sql } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import type { Db } from '../client.ts'
import { memoryReviews } from '../schema/index.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import {
  findSummariesToReview,
  messageIdsAfter,
  previousReviewCoveredUntil,
  recordReviewFailure,
} from './memory-reviews.ts'
import { applyReview } from './memory-apply.ts'
import { saveConversationSummary } from './summaries.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

const NOW = new Date('2026-12-09T12:00:00Z')

/** A conversation with a stored summary covering `coveredUntil` (microsecond text). */
async function summarised(db: Db, userId: string, coveredUntil: string) {
  const data = createUserData(db, { id: userId })
  const conversation = await data.conversations.create()
  await saveConversationSummary(db, {
    conversationId: conversation.id,
    userId,
    summary: 'notes',
    coveredUntil,
  })
  return conversation.id
}

async function reviews(db: Db, conversationId: string) {
  const result = await db.execute<{
    status: string
    attempts: number
    covered_until: string
  }>(
    sql`select status, attempts, covered_until::text from ${memoryReviews} where conversation_id = ${conversationId} order by covered_until`,
  )
  return result.rows
}

describe('findSummariesToReview', () => {
  test('returns summaries with no finished review, oldest first, with covered_until as text', async () => {
    const db = getDb()
    const user = await addUser(db)
    const late = await summarised(db, user.id, '2026-12-09 10:00:00.000002+00')
    const early = await summarised(db, user.id, '2026-12-09 09:00:00.000001+00')
    const found = await findSummariesToReview(db, {
      limit: 100,
      perUserPerDay: 100,
      now: NOW,
    })
    const mine = found.filter(row => row.userId === user.id)
    expect(mine.map(row => row.conversationId)).toEqual([early, late])
    expect(mine[0]?.coveredUntil).toMatch(/\.000001/)
  })

  test('skips a pair with a done or failed review, and a retry only below 3 attempts', async () => {
    const db = getDb()
    const user = await addUser(db)
    const c = await summarised(db, user.id, '2026-12-09 10:00:00.000123+00')
    const pair = {
      conversationId: c,
      userId: user.id,
      coveredUntil: '2026-12-09 10:00:00.000123+00',
    }
    await recordReviewFailure(db, pair)
    await recordReviewFailure(db, pair)
    expect(
      (
        await findSummariesToReview(db, {
          limit: 100,
          perUserPerDay: 100,
          now: NOW,
        })
      ).some(row => row.conversationId === c),
    ).toBe(true)
    expect(await recordReviewFailure(db, pair)).toEqual({
      attempts: 3,
      status: 'failed',
    })
    expect(
      (
        await findSummariesToReview(db, {
          limit: 100,
          perUserPerDay: 100,
          now: NOW,
        })
      ).some(row => row.conversationId === c),
    ).toBe(false)
  })

  test('a later covered_until of the same conversation is a new row', async () => {
    const db = getDb()
    const user = await addUser(db)
    const c = await summarised(db, user.id, '2026-12-09 10:00:00.000001+00')
    await applyReview(db, {
      userId: user.id,
      conversationId: c,
      coveredUntil: '2026-12-09 10:00:00.000001+00',
      limit: 20,
      changes: [],
    })
    expect(await reviews(db, c)).toHaveLength(1)
    await saveConversationSummary(db, {
      conversationId: c,
      userId: user.id,
      summary: 'more',
      coveredUntil: '2026-12-09 11:00:00.000001+00',
    })
    const found = await findSummariesToReview(db, {
      limit: 100,
      perUserPerDay: 100,
      now: NOW,
    })
    expect(found.filter(row => row.conversationId === c)).toHaveLength(1)
  })

  test('a user with perUserPerDay reviews finished today gets no more today, and nobody else is affected', async () => {
    const db = getDb()
    const busy = await addUser(db)
    const other = await addUser(db)
    for (let n = 0; n < 2; n += 1) {
      const c = await summarised(
        db,
        busy.id,
        `2026-12-09 0${String(n)}:00:00.000001+00`,
      )
      await applyReview(
        db,
        {
          userId: busy.id,
          conversationId: c,
          coveredUntil: `2026-12-09 0${String(n)}:00:00.000001+00`,
          limit: 20,
          changes: [],
        },
        NOW,
      )
      await db.execute(
        sql`update ${memoryReviews} set reviewed_at = ${NOW.toISOString()}::timestamptz where conversation_id = ${c}`,
      )
    }
    const waiting = await summarised(
      db,
      busy.id,
      '2026-12-09 11:00:00.000001+00',
    )
    const free = await summarised(db, other.id, '2026-12-09 11:00:00.000001+00')
    const found = await findSummariesToReview(db, {
      limit: 100,
      perUserPerDay: 2,
      now: NOW,
    })
    const ids = found.map(row => row.conversationId)
    expect(ids).not.toContain(waiting)
    expect(ids).toContain(free)
  })

  test('within one call a user gets only the slots left', async () => {
    const db = getDb()
    const user = await addUser(db)
    for (let n = 0; n < 4; n += 1) {
      await summarised(db, user.id, `2026-12-09 0${String(n)}:00:00.000001+00`)
    }
    const found = await findSummariesToReview(db, {
      limit: 100,
      perUserPerDay: 3,
      now: NOW,
    })
    expect(found.filter(row => row.userId === user.id)).toHaveLength(3)
  })

  test('limits the batch', async () => {
    const db = getDb()
    const user = await addUser(db)
    for (let n = 0; n < 3; n += 1) {
      await summarised(db, user.id, `2026-12-09 0${String(n)}:00:00.000001+00`)
    }
    const found = await findSummariesToReview(db, {
      limit: 2,
      perUserPerDay: 100,
      now: NOW,
    })
    expect(found).toHaveLength(2)
  })
})

describe('the review cut', () => {
  test('previousReviewCoveredUntil finds the newest earlier done review as text', async () => {
    const db = getDb()
    const user = await addUser(db)
    const c = await summarised(db, user.id, '2026-12-09 10:00:00.000123+00')
    await applyReview(db, {
      userId: user.id,
      conversationId: c,
      coveredUntil: '2026-12-09 10:00:00.000123+00',
      limit: 20,
      changes: [],
    })
    const before = await previousReviewCoveredUntil(db, {
      conversationId: c,
      before: '2026-12-09 11:00:00+00',
    })
    expect(before).toMatch(/10:00:00\.000123/)
    expect(
      await previousReviewCoveredUntil(db, {
        conversationId: c,
        before: '2026-12-09 10:00:00.000123+00',
      }),
    ).toBeUndefined()
  })

  test('messageIdsAfter keeps a message created inside the same millisecond but later', async () => {
    const db = getDb()
    const user = await addUser(db)
    const data = createUserData(db, user)
    const conversation = await data.conversations.create()
    const made = await data.messages.append({
      conversationId: conversation.id,
      role: 'user',
      parts: text('hi'),
    })
    const id = made?.message.id ?? ''
    await db.execute(
      sql`update messages set created_at = '2026-12-09 10:00:00.000900+00' where id = ${id}`,
    )
    const same = await messageIdsAfter(db, {
      conversationId: conversation.id,
      userId: user.id,
      after: '2026-12-09 10:00:00.000100+00',
    })
    expect(same.has(id)).toBe(true)
    const later = await messageIdsAfter(db, {
      conversationId: conversation.id,
      userId: user.id,
      after: '2026-12-09 10:00:00.001+00',
    })
    expect(later.has(id)).toBe(false)
  })
})

describe('untoldChanges and markTold', () => {
  async function finished(
    db: Db,
    userId: string,
    stamp: string,
    count: number,
  ) {
    const c = await summarised(db, userId, stamp)
    const changes = Array.from({ length: count }, (_, n) => ({
      action: 'add' as const,
      text: `${stamp} ${String(n)}`,
    }))
    const [row] = (
      await db.execute<{ id: string }>(sql`
        insert into ${memoryReviews} (user_id, conversation_id, covered_until, status, changes, reviewed_at)
        values (${userId}, ${c}, ${stamp}::timestamptz, 'done', ${JSON.stringify(changes)}::jsonb, ${stamp}::timestamptz)
        returning id`)
    ).rows
    return row?.id ?? ''
  }

  test('reports each change once, in the next chat only', async () => {
    const db = getDb()
    const user = await addUser(db)
    const repo = createUserData(db, user).memoryReviews
    const first = await finished(db, user.id, '2026-12-09 08:00:00+00', 2)
    const second = await finished(db, user.id, '2026-12-09 09:00:00+00', 1)
    const untold = await repo.untoldChanges()
    expect(untold.reviewIds).toEqual([first, second])
    expect(untold.changes).toHaveLength(3)
    expect(untold.changes[0]).toMatchObject({
      text: '2026-12-09 08:00:00+00 0',
    })
    expect(await repo.markTold(untold.reviewIds)).toBe(2)
    expect((await repo.untoldChanges()).changes).toEqual([])
    expect(await repo.markTold(untold.reviewIds)).toBe(0)
  })

  test('60 untold changes return 50', async () => {
    const db = getDb()
    const user = await addUser(db)
    for (let n = 0; n < 6; n += 1) {
      await finished(db, user.id, `2026-12-09 0${String(n)}:00:00+00`, 10)
    }
    const untold = await createUserData(db, user).memoryReviews.untoldChanges()
    expect(untold.changes).toHaveLength(50)
  })

  test('reviews with no changes, failed reviews and a malformed stored value are not reported', async () => {
    const db = getDb()
    const user = await addUser(db)
    const c = await summarised(db, user.id, '2026-12-09 08:00:00+00')
    await db.execute(
      sql`insert into ${memoryReviews} (user_id, conversation_id, covered_until, status, changes, reviewed_at) values (${user.id}, ${c}, '2026-12-09 08:00:00+00', 'done', '[{"action":"nope"}]'::jsonb, now())`,
    )
    const c2 = await summarised(db, user.id, '2026-12-09 09:00:00+00')
    await db.execute(
      sql`insert into ${memoryReviews} (user_id, conversation_id, covered_until, status, changes, reviewed_at) values (${user.id}, ${c2}, '2026-12-09 09:00:00+00', 'failed', '[{"action":"add","text":"x"}]'::jsonb, now())`,
    )
    const untold = await createUserData(db, user).memoryReviews.untoldChanges()
    expect(untold).toEqual({ reviewIds: [], changes: [], problems: 1 })
  })

  test("another user's reviews are invisible and cannot be marked told", async () => {
    const db = getDb()
    const owner = await addUser(db)
    const id = await finished(db, owner.id, '2026-12-09 08:00:00+00', 1)
    const other = createUserData(db, await addUser(db)).memoryReviews
    expect((await other.untoldChanges()).changes).toEqual([])
    expect(await other.markTold([id])).toBe(0)
    expect(
      (await createUserData(db, owner).memoryReviews.untoldChanges()).changes,
    ).toHaveLength(1)
  })

  test('deleting the conversation deletes its review', async () => {
    const db = getDb()
    const user = await addUser(db)
    const id = await finished(db, user.id, '2026-12-09 08:00:00+00', 1)
    await db.execute(
      sql`delete from conversations where id = (select conversation_id from ${memoryReviews} where id = ${id})`,
    )
    expect(
      (await db.execute(sql`select 1 from ${memoryReviews} where id = ${id}`))
        .rows,
    ).toHaveLength(0)
  })
})
