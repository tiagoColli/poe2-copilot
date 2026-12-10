import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { createDb, type Db, type DbHandle } from '../client.ts'
import { migrateDatabase } from '../migrate.ts'
import {
  accounts,
  conversations,
  invites,
  memoryReviews,
  messageFeedback,
  messageReports,
  messages,
  modelCalls,
  pastedItems,
  conversationSummaries,
  sessions,
  toolCalls,
  userMemory,
  users,
} from '../schema/index.ts'
import {
  createScratchDatabase,
  DROP_DATABASE_MS,
  type ScratchDatabase,
} from '../test-scratch-db.ts'

import { first, sampleItem } from './test-support.ts'
import { userOwnedTables } from './user-tables.ts'
import { withRollback } from '../testing.ts'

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

type Seeded = { userId: string; conversationId: string; messageId: string }

/**
 * One seed per table that has a user column. A later ticket that adds such
 * a table adds its seed here; the catalog test below fails until it does.
 */
const seeds: Record<string, (tx: Db, seeded: Seeded) => Promise<void>> = {
  sessions: async (tx, { userId }) => {
    await tx.insert(sessions).values({
      userId,
      token: crypto.randomUUID(),
      expiresAt: new Date(Date.now() + 86_400_000),
    })
  },
  accounts: async (tx, { userId }) => {
    await tx.insert(accounts).values({
      userId,
      accountId: crypto.randomUUID(),
      providerId: 'google',
    })
  },
  invites: async (tx, { userId }) => {
    await tx.insert(invites).values({
      email: `${crypto.randomUUID()}@example.com`,
      invitedByUserId: userId,
    })
  },
  conversations: async () => {},
  messages: async () => {},
  tool_calls: async (tx, { userId, conversationId, messageId }) => {
    await tx.insert(toolCalls).values({
      userId,
      conversationId,
      messageId,
      toolCallId: 't1',
      name: 'ping',
      arguments: {},
    })
  },
  message_feedback: async (tx, { userId, messageId }) => {
    await tx.insert(messageFeedback).values({ userId, messageId, rating: 'up' })
  },
  pasted_items: async (tx, { userId, conversationId }) => {
    await tx
      .insert(pastedItems)
      .values({ userId, conversationId, ...sampleItem() })
  },
  memory_reviews: async (tx, { userId, conversationId }) => {
    await tx.insert(memoryReviews).values({
      userId,
      conversationId,
      coveredUntil: new Date(),
      status: 'done',
      changes: [{ action: 'add', text: 'prefers melee builds' }],
    })
  },
  message_reports: async (tx, { userId, conversationId, messageId }) => {
    await tx.insert(messageReports).values({
      userId,
      conversationId,
      messageId,
      comment: 'wrong',
      snapshot: { version: 1 },
    })
  },
  user_memory: async (tx, { userId, conversationId }) => {
    await tx
      .insert(userMemory)
      .values({ userId, conversationId, text: 'prefers melee builds' })
  },
  conversation_summaries: async (tx, { userId, conversationId }) => {
    await tx.insert(conversationSummaries).values({
      userId,
      conversationId,
      summary: 'notes',
      coveredUntil: new Date(),
    })
  },
  model_calls: async (tx, { userId, conversationId, messageId }) => {
    await tx.insert(modelCalls).values({
      userId,
      conversationId,
      messageId,
      purpose: 'chat',
      model: 'm',
      cost: 0.00123456,
    })
  },
}

/** Tables whose row stays when the user goes, each with the reason. */
const STAYS: Record<string, { column: string; reason: string }[]> = {
  model_calls: [
    { column: 'user_id', reason: 'spend history stays' },
    { column: 'conversation_id', reason: 'spend history stays' },
    { column: 'message_id', reason: 'spend history stays' },
  ],
  invites: [
    {
      column: 'invited_by_user_id',
      reason: 'the invite belongs to an email address, not to the admin',
    },
  ],
}

async function tablesWithAUserColumn(tx: Db): Promise<string[]> {
  return [...new Set((await userOwnedTables(tx)).map(entry => entry.table))]
}

async function seedUser(tx: Db, name: string): Promise<Seeded> {
  const user = first(
    await tx
      .insert(users)
      .values({ name, email: `${crypto.randomUUID()}@example.com` })
      .returning(),
  )
  const conversation = first(
    await tx.insert(conversations).values({ userId: user.id }).returning(),
  )
  const root = first(
    await tx
      .insert(messages)
      .values({
        userId: user.id,
        conversationId: conversation.id,
        role: 'user',
        parts: [{ type: 'text', text: 'hi' }],
      })
      .returning(),
  )
  await tx.insert(messages).values({
    userId: user.id,
    conversationId: conversation.id,
    parentId: root.id,
    role: 'assistant',
    parts: [{ type: 'text', text: 'hello' }],
  })
  const seeded = {
    userId: user.id,
    conversationId: conversation.id,
    messageId: root.id,
  }
  for (const seed of Object.values(seeds)) await seed(tx, seeded)
  return seeded
}

async function count(tx: Db, table: string, column: string, value: string) {
  const result = await tx.execute<{ n: number }>(
    sql`select count(*)::int as n from ${sql.identifier(table)} where ${sql.identifier(column)} = ${value}`,
  )
  return first(result.rows).n
}

describe('deleting a user', () => {
  test('every table with a user column has a seed in this test', async () => {
    const found = await tablesWithAUserColumn(db)
    const missing = found.filter(name => !(name in seeds))
    expect(missing, `no seed for: ${missing.join(', ')}`).toEqual([])
  })

  test('leaves no row in any table with a user column except the allow-listed ones', async () => {
    await withRollback(db, async tx => {
      const a = await seedUser(tx, 'A')
      const b = await seedUser(tx, 'B')
      await tx.delete(users).where(eq(users.id, a.userId))

      for (const table of await tablesWithAUserColumn(tx)) {
        const stays = STAYS[table]
        if (stays === undefined) {
          const result = await tx.execute<{ n: number }>(
            sql`select count(*)::int as n from ${sql.identifier(table)} where user_id = ${a.userId}`,
          )
          expect(first(result.rows).n, `${table} kept a row`).toBe(0)
          expect(
            await count(tx, table, 'user_id', b.userId),
            `${table} lost B's row`,
          ).toBeGreaterThan(0)
        }
      }

      const calls = await tx.select().from(modelCalls)
      const row = calls.find(
        call => call.cost === 0.00123456 && call.userId === null,
      )
      expect(row).toBeDefined()
      expect(row?.conversationId).toBeNull()
      expect(row?.messageId).toBeNull()
      expect(calls.filter(call => call.userId === b.userId)).toHaveLength(1)

      const kept = await tx.select().from(invites)
      expect(kept.some(invite => invite.invitedByUserId === null)).toBe(true)
      expect(kept.some(invite => invite.invitedByUserId === b.userId)).toBe(
        true,
      )

      for (const [table, entries] of Object.entries(STAYS)) {
        expect(entries.length, `${table} needs a reason`).toBeGreaterThan(0)
      }
    })
  })

  test('a plain uuid column named user_id with no foreign key is found by name', async () => {
    await withRollback(db, async tx => {
      await tx.execute(sql`create table scratch_owned (id uuid, user_id uuid)`)
      expect(await tablesWithAUserColumn(tx)).toContain('scratch_owned')
    })
  })
})

describe('deleting a conversation', () => {
  test('removes its messages, tool calls and ratings and clears the model call references', async () => {
    await withRollback(db, async tx => {
      const a = await seedUser(tx, 'A')
      await tx
        .delete(conversations)
        .where(eq(conversations.id, a.conversationId))

      expect(
        await count(tx, 'messages', 'conversation_id', a.conversationId),
      ).toBe(0)
      expect(
        await count(tx, 'tool_calls', 'conversation_id', a.conversationId),
      ).toBe(0)
      expect(await count(tx, 'message_feedback', 'user_id', a.userId)).toBe(0)
      expect(await count(tx, 'pasted_items', 'user_id', a.userId)).toBe(0)
      expect(
        await count(tx, 'conversation_summaries', 'user_id', a.userId),
      ).toBe(0)
      expect(await count(tx, 'memory_reviews', 'user_id', a.userId)).toBe(0)
      expect(await count(tx, 'user_memory', 'user_id', a.userId)).toBe(1)
      expect(
        await count(tx, 'user_memory', 'conversation_id', a.conversationId),
      ).toBe(0)
      expect(await count(tx, 'message_reports', 'user_id', a.userId)).toBe(1)
      const calls = await tx.select().from(modelCalls)
      expect(calls).toHaveLength(1)
      expect(calls[0]?.userId).toBe(a.userId)
      expect(calls[0]?.conversationId).toBeNull()
      expect(calls[0]?.messageId).toBeNull()
    })
  })
})
