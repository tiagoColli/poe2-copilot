import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { createDb, type Db, type DbHandle } from '../client.ts'
import { migrateDatabase } from '../migrate.ts'
import { conversations, messages, toolCalls, users } from '../schema/index.ts'
import {
  createScratchDatabase,
  DROP_DATABASE_MS,
  type ScratchDatabase,
} from '../test-scratch-db.ts'

import { first } from './test-support.ts'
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

async function seedConversation(tx: Db) {
  const user = first(
    await tx
      .insert(users)
      .values({ name: 'A', email: `${crypto.randomUUID()}@example.com` })
      .returning(),
  )
  const conversation = first(
    await tx.insert(conversations).values({ userId: user.id }).returning(),
  )
  return { user, conversation }
}

function message(
  userId: string,
  conversationId: string,
  extra: Partial<typeof messages.$inferInsert> = {},
) {
  return {
    userId,
    conversationId,
    role: 'user' as const,
    parts: [{ type: 'text', text: 'hi' }],
    ...extra,
  }
}

describe('constraints', () => {
  test('messages.status accepts the five statuses and refuses done', async () => {
    await withRollback(db, async tx => {
      const { user, conversation } = await seedConversation(tx)
      for (const status of [
        'streaming',
        'complete',
        'stopped',
        'error',
        'interrupted',
      ] as const) {
        await tx
          .insert(messages)
          .values(message(user.id, conversation.id, { status }))
      }
      await expect(
        tx.transaction(inner =>
          inner.insert(messages).values(
            message(user.id, conversation.id, {
              status: 'done' as 'complete',
            }),
          ),
        ),
      ).rejects.toThrow()
    })
  })

  test('a role of tool is refused', async () => {
    await withRollback(db, async tx => {
      const { user, conversation } = await seedConversation(tx)
      await expect(
        tx.transaction(inner =>
          inner
            .insert(messages)
            .values(
              message(user.id, conversation.id, { role: 'tool' as 'user' }),
            ),
        ),
      ).rejects.toThrow()
    })
  })

  test('a client id is unique per conversation, null ids are not', async () => {
    await withRollback(db, async tx => {
      const { user, conversation } = await seedConversation(tx)
      await tx
        .insert(messages)
        .values([
          message(user.id, conversation.id),
          message(user.id, conversation.id),
          message(user.id, conversation.id, { clientId: 'c1' }),
        ])
      await expect(
        tx.transaction(inner =>
          inner
            .insert(messages)
            .values(message(user.id, conversation.id, { clientId: 'c1' })),
        ),
      ).rejects.toThrow()
    })
  })

  test('parts that is not an array is refused', async () => {
    await withRollback(db, async tx => {
      const { user, conversation } = await seedConversation(tx)
      await expect(
        tx.transaction(inner =>
          inner.insert(messages).values({
            ...message(user.id, conversation.id),
            parts: { type: 'text' } as unknown as unknown[],
          }),
        ),
      ).rejects.toThrow()
    })
  })

  test('origins that is not an array is refused', async () => {
    await withRollback(db, async tx => {
      const { user, conversation } = await seedConversation(tx)
      const m = first(
        await tx
          .insert(messages)
          .values(message(user.id, conversation.id))
          .returning(),
      )
      await expect(
        tx.transaction(inner =>
          inner.insert(toolCalls).values({
            userId: user.id,
            conversationId: conversation.id,
            messageId: m.id,
            toolCallId: 't1',
            name: 'ping',
            arguments: {},
            origins: {} as never,
          }),
        ),
      ).rejects.toThrow()
    })
  })
})

describe('a branch of three messages', () => {
  test('can be stored, and deleting the conversation removes it all', async () => {
    await withRollback(db, async tx => {
      const { user, conversation } = await seedConversation(tx)
      const root = first(
        await tx
          .insert(messages)
          .values(message(user.id, conversation.id))
          .returning(),
      )
      const [one, second] = await tx
        .insert(messages)
        .values([
          message(user.id, conversation.id, {
            parentId: root.id,
            role: 'assistant',
          }),
          message(user.id, conversation.id, {
            parentId: root.id,
            role: 'assistant',
          }),
        ])
        .returning()
      await tx
        .update(conversations)
        .set({ currentMessageId: second?.id })
        .where(eq(conversations.id, conversation.id))
      expect(one?.parentId).toBe(second?.parentId)

      await tx
        .delete(conversations)
        .where(eq(conversations.id, conversation.id))
      const left = await tx.execute(
        sql`select count(*)::int as n from messages where conversation_id = ${conversation.id}`,
      )
      expect(left.rows[0]).toEqual({ n: 0 })
    })
  })
})
