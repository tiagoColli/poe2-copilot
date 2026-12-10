import { loadDatabaseConfig } from '@poe2/core'
import { users, type Db } from '@poe2/db'
import { createUserData } from '@poe2/db/chat'
import { createTestDb, withRollback } from '@poe2/db/testing'
import { sql } from 'drizzle-orm'
import { afterAll, describe, expect, test, vi } from 'vitest'
import type { JobContext } from './define.ts'
import {
  defaultSummaryDeps,
  summarizeConversations,
} from './summarize-conversations.ts'
import { testJobContext } from './test-context.ts'

const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

afterAll(async () => {
  await handle.close()
})

/** Minutes ago, with a microsecond tail, so a value that went through a JS Date would no longer match. */
const ago = (minutes: number) =>
  sql`now() - make_interval(mins => ${minutes}) + make_interval(secs => 0.000123)`

async function conversation(tx: Db, minutesAgo: number) {
  const [user] = await tx
    .insert(users)
    .values({ name: 'T', email: `${crypto.randomUUID()}@example.com` })
    .returning()
  const data = createUserData(tx, { id: user?.id ?? '' })
  const made = await data.conversations.create()
  const ask = await data.messages.append({
    conversationId: made.id,
    role: 'user',
    parts: [{ type: 'text', text: 'what is a good armour' }],
  })
  const answer = await data.messages.append({
    conversationId: made.id,
    parentId: ask?.message.id ?? '',
    role: 'assistant',
    parts: [{ type: 'text', text: 'a good armour is one with life' }],
  })
  await tx.execute(
    sql`update messages set created_at = ${ago(minutesAgo)} where conversation_id = ${made.id}`,
  )
  return {
    id: made.id,
    userId: user?.id ?? '',
    data,
    answerId: answer?.message.id ?? '',
  }
}

function context(tx: Db) {
  const generate = vi.fn(() =>
    Promise.resolve({ text: 'Goal: pick an armour.' }),
  )
  const model = {
    generate,
    stream: () => {
      throw new Error('not used')
    },
    lookupGeneration: () => Promise.reject(new Error('not used')),
  } as unknown as JobContext['model']
  return { ctx: testJobContext({ db: tx, model }), generate }
}

const summaries = async (tx: Db) =>
  (
    await tx.execute<{ conversation_id: string; updated_at: string }>(
      sql`select conversation_id, updated_at::text from conversation_summaries`,
    )
  ).rows

describe('summarize-conversations against the database', () => {
  test('one summary per quiet period; a second run changes nothing', () =>
    withRollback(db, async tx => {
      const quiet = await conversation(tx, 90)
      const recent = await conversation(tx, 5)
      const { ctx, generate } = context(tx)
      const first = await summarizeConversations(ctx, defaultSummaryDeps(tx))
      expect(first.saved).toBeGreaterThanOrEqual(1)
      const rows = await summaries(tx)
      expect(rows.map(r => r.conversation_id)).toContain(quiet.id)
      expect(rows.map(r => r.conversation_id)).not.toContain(recent.id)

      const calls = generate.mock.calls.length
      const second = await summarizeConversations(ctx, defaultSummaryDeps(tx))
      expect(second.saved).toBe(0)
      expect(generate.mock.calls.length).toBe(calls)
      expect(await summaries(tx)).toEqual(rows)
    }))

  test('summarises again when a conversation continues and goes quiet again, still one row', () =>
    withRollback(db, async tx => {
      const c = await conversation(tx, 90)
      const { ctx } = context(tx)
      await summarizeConversations(ctx, defaultSummaryDeps(tx))
      // now() is the same for the whole test transaction, so the first write is moved back
      await tx.execute(
        sql`update conversation_summaries set updated_at = now() - interval '1 hour'`,
      )
      const [firstRow] = (await summaries(tx)).filter(
        r => r.conversation_id === c.id,
      )
      const next = await c.data.messages.append({
        conversationId: c.id,
        parentId: c.answerId,
        role: 'user',
        parts: [{ type: 'text', text: 'and gloves?' }],
      })
      const after = await c.data.messages.append({
        conversationId: c.id,
        parentId: next?.message.id ?? '',
        role: 'assistant',
        parts: [{ type: 'text', text: 'gloves with resists' }],
      })
      await tx.execute(
        sql`update messages set created_at = ${ago(45)} where id in (${next?.message.id}, ${after?.message.id})`,
      )
      await summarizeConversations(ctx, defaultSummaryDeps(tx))
      const rows = (await summaries(tx)).filter(r => r.conversation_id === c.id)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.updated_at).not.toBe(firstRow?.updated_at)
    }))

  test('leaves a conversation with a message five minutes old alone', () =>
    withRollback(db, async tx => {
      const c = await conversation(tx, 5)
      const { ctx, generate } = context(tx)
      await summarizeConversations(ctx, defaultSummaryDeps(tx))
      expect(generate).not.toHaveBeenCalled()
      expect((await summaries(tx)).map(r => r.conversation_id)).not.toContain(
        c.id,
      )
    }))
})

describe('the memory step against the database', () => {
  const settings = {
    CHAT_SUMMARY_QUIET_MINUTES: 30,
    CHAT_SUMMARY_BATCH: 10,
    CHAT_RETENTION_DAYS: 30,
    CHAT_PURGE_GRACE_DAYS: 14,
    MEMORY_MAX_PROPOSALS: 5,
    MEMORY_REVIEWS_PER_USER_PER_DAY: 5,
    MEMORY_MAX_ENTRIES: 20,
    MODEL_MEMORY_REVIEW: 'x/reviewer',
  }

  function scripted() {
    const prompts: { kind: string; prompt: string }[] = []
    const generate = vi.fn(
      (request: { instructions?: string; prompt?: string }) => {
        const system = request.instructions ?? ''
        const kind = system.includes('You keep the memory list')
          ? 'proposer'
          : system.includes('You review proposed changes')
            ? 'reviewer'
            : 'summary'
        prompts.push({ kind, prompt: request.prompt ?? '' })
        // like the real proposer, proposes only from the text marked NEW
        const [newText = ''] = (request.prompt ?? '').split('EARLIER')
        const answer =
          kind === 'proposer'
            ? JSON.stringify({
                proposals: newText.includes('I play melee')
                  ? [{ action: 'add', text: 'plays melee' }]
                  : [],
              })
            : kind === 'reviewer'
              ? JSON.stringify({
                  decisions: [{ ref: 'p1', verdict: 'approve' }],
                })
              : 'Goal: pick an armour.'
        return Promise.resolve({ text: answer })
      },
    )
    const model = {
      generate,
      stream: () => {
        throw new Error('not used')
      },
      lookupGeneration: () => Promise.reject(new Error('not used')),
    } as unknown as JobContext['model']
    return { model, prompts }
  }

  test('saves what the reviewer approves, and does not re-add an entry the user deleted when the conversation continues', () =>
    withRollback(db, async tx => {
      const quiet = await conversation(tx, 90)
      await tx.execute(
        sql`update messages set parts = '[{"type":"text","text":"I play melee"}]'::jsonb where conversation_id = ${quiet.id} and role = 'user'`,
      )
      const { model, prompts } = scripted()
      const ctx = testJobContext({ db: tx, model, settings })
      await summarizeConversations(ctx, defaultSummaryDeps(tx))
      const memory = quiet.data.memory
      expect((await memory.list()).map(row => row.text)).toEqual([
        'plays melee',
      ])

      await memory.remove((await memory.list())[0]?.id ?? '')
      const more = await quiet.data.messages.append({
        conversationId: quiet.id,
        parentId: quiet.answerId,
        role: 'user',
        parts: [{ type: 'text', text: 'what about boots' }],
      })
      await quiet.data.messages.append({
        conversationId: quiet.id,
        parentId: more?.message.id ?? '',
        role: 'assistant',
        parts: [{ type: 'text', text: 'boots need movement speed' }],
      })
      await tx.execute(
        sql`update messages set created_at = ${ago(60)} where conversation_id = ${quiet.id} and created_at > now() - interval '1 minute'`,
      )
      prompts.length = 0
      await summarizeConversations(ctx, defaultSummaryDeps(tx))
      const proposer = prompts.find(entry => entry.kind === 'proposer')
      expect(proposer).toBeDefined()
      const [freshPart = ''] = (proposer?.prompt ?? '').split('EARLIER')
      expect(freshPart).toContain('what about boots')
      expect(freshPart).not.toContain('I play melee')
      expect(await memory.list()).toEqual([])
    }))
})
