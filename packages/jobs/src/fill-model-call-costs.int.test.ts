import { loadDatabaseConfig } from '@poe2/core'
import type { Db } from '@poe2/db'
import { createTestDb, withRollback } from '@poe2/db/testing'
import { createModelCallRecorder } from '@poe2/db/system'
import { sql } from 'drizzle-orm'
import { afterAll, describe, expect, test, vi } from 'vitest'
import { fillModelCallCostsJob } from './fill-model-call-costs.ts'
import { testJobContext } from './test-context.ts'

const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

afterAll(async () => {
  await handle.close()
})

const MINUTE = 60_000

async function seed(
  tx: Db,
  generationId: string,
  ageMs: number,
  patch: { cost?: number; provider?: string; ended?: 'aborted' | 'stop' } = {},
) {
  const recorder = createModelCallRecorder(tx)
  const id = await recorder.open({ purpose: 'chat', model: 'm' })
  await recorder.update(id, { generationId, ...patch })
  await tx.execute(
    sql`update model_calls set created_at = ${new Date(Date.now() - ageMs)} where id = ${id}`,
  )
  return id
}

async function read(tx: Db, id: string) {
  const result = await tx.execute<{
    cost: string | null
    provider: string | null
    ended: string | null
    input_tokens: number | null
  }>(
    sql`select cost, provider, ended, input_tokens from model_calls where id = ${id}`,
  )
  return result.rows[0]
}

function context(tx: Db, lookup: (id: string) => Promise<unknown>) {
  return testJobContext({
    db: tx,
    model: {
      stream: vi.fn(),
      generate: vi.fn(),
      lookupGeneration: vi.fn(lookup) as never,
    },
  })
}

const found = {
  found: true,
  costUsd: 0.0001374,
  cancelled: true,
  inputTokens: 20,
  outputTokens: 3,
  cachedTokens: 0,
  provider: 'Anthropic',
}

describe('fill-model-call-costs against the database', () => {
  test('fills cost, tokens and provider of a call that ended without usage', () =>
    withRollback(db, async tx => {
      await tx.execute(sql`delete from model_calls`)
      const id = await seed(tx, 'gen-1', 5 * MINUTE, { ended: 'aborted' })
      await fillModelCallCostsJob.handler(
        {},
        context(tx, () => Promise.resolve(found)),
      )
      expect(await read(tx, id)).toMatchObject({
        provider: 'Anthropic',
        ended: 'aborted',
        input_tokens: 20,
      })
      expect(Number((await read(tx, id))?.cost)).toBeCloseTo(0.0001374)
    }))

  test('a costed row is untouched, and a null provider is filled', () =>
    withRollback(db, async tx => {
      await tx.execute(sql`delete from model_calls`)
      const costed = await seed(tx, 'gen-2', 5 * MINUTE, {
        cost: 1,
        provider: 'Mine',
        ended: 'stop',
      })
      const noProvider = await seed(tx, 'gen-3', 5 * MINUTE, {
        cost: 2,
        ended: 'stop',
      })
      await fillModelCallCostsJob.handler(
        {},
        context(tx, () => Promise.resolve(found)),
      )
      expect(Number((await read(tx, costed))?.cost)).toBe(1)
      expect((await read(tx, costed))?.provider).toBe('Mine')
      expect(Number((await read(tx, noProvider))?.cost)).toBe(2)
      expect((await read(tx, noProvider))?.provider).toBe('Anthropic')
    }))

  test('a row under a minute or over a day old is skipped', () =>
    withRollback(db, async tx => {
      await tx.execute(sql`delete from model_calls`)
      const young = await seed(tx, 'gen-4', 10_000)
      const old = await seed(tx, 'gen-5', 25 * 60 * MINUTE)
      const lookup = vi.fn(() => Promise.resolve(found))
      await fillModelCallCostsJob.handler({}, context(tx, lookup))
      expect(lookup).not.toHaveBeenCalled()
      expect((await read(tx, young))?.cost).toBeNull()
      expect((await read(tx, old))?.cost).toBeNull()
    }))

  test('a record that is not found leaves the row', () =>
    withRollback(db, async tx => {
      await tx.execute(sql`delete from model_calls`)
      const id = await seed(tx, 'gen-6', 5 * MINUTE)
      await fillModelCallCostsJob.handler(
        {},
        context(tx, () => Promise.resolve({ found: false })),
      )
      expect((await read(tx, id))?.cost).toBeNull()
    }))

  test('at most 50 rows are handled per run, oldest first', () =>
    withRollback(db, async tx => {
      await tx.execute(sql`delete from model_calls`)
      const ids: string[] = []
      for (let i = 0; i < 60; i += 1) {
        ids.push(await seed(tx, `gen-b${String(i)}`, (100 - i) * MINUTE))
      }
      const lookup = vi.fn(() => Promise.resolve(found))
      await fillModelCallCostsJob.handler({}, context(tx, lookup))
      expect(lookup).toHaveBeenCalledTimes(50)
      expect((await read(tx, ids[0] ?? ''))?.cost).not.toBeNull()
      expect((await read(tx, ids[59] ?? ''))?.cost).toBeNull()
    }))

  test('a 401 fails the run', () =>
    withRollback(db, async tx => {
      await tx.execute(sql`delete from model_calls`)
      await seed(tx, 'gen-7', 5 * MINUTE)
      await expect(
        fillModelCallCostsJob.handler(
          {},
          context(tx, () => Promise.reject(new Error('401'))),
        ),
      ).rejects.toThrow('401')
    }))
})
