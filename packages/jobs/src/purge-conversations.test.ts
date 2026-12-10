import type { PurgeCandidate, PurgeResult } from '@poe2/db/system'
import { describe, expect, test, vi } from 'vitest'
import { jobs } from './index.ts'
import {
  purgeConversations,
  purgeConversationsJob,
  type PurgeJobDeps,
} from './purge-conversations.ts'
import { testJobContext } from './test-context.ts'

const NOW = Date.UTC(2026, 2, 31, 4, 0)

const candidate = (id: string, over: Partial<PurgeCandidate> = {}) => ({
  conversationId: id,
  eligible: true,
  summaryCurrent: true,
  pastGrace: false,
  ...over,
})

const many = (n: number) =>
  Array.from({ length: n }, (_, i) => candidate(`c${String(i)}`))

function setup(
  found: PurgeCandidate[],
  options: { chunk?: number; signal?: AbortSignal; skip?: string[] } = {},
) {
  const calls: string[][] = []
  const findPurgeable = vi.fn(() => Promise.resolve(found))
  const deps: PurgeJobDeps = {
    findPurgeable,
    purge: (ids): Promise<PurgeResult> => {
      calls.push([...ids])
      const skipped = ids.filter(id => options.skip?.includes(id))
      return Promise.resolve({
        purged: ids.filter(id => !skipped.includes(id)),
        skipped,
        deleted: { messages: ids.length },
      })
    },
    now: () => NOW,
    chunk: options.chunk ?? 100,
  }
  const events: { level: string; message: string; data?: unknown }[] = []
  const ctx = testJobContext({
    ...(options.signal && { signal: options.signal }),
  })
  vi.spyOn(ctx.run, 'event').mockImplementation(
    (level, _area, message, data) => {
      events.push({ level, message, data })
      return Promise.resolve()
    },
  )
  return { ctx, deps, calls, events, findPurgeable }
}

describe('the purge-conversations job', () => {
  test('runs daily at 04:00 and is in the job list', () => {
    expect(purgeConversationsJob.cron).toBe('0 4 * * *')
    expect(purgeConversationsJob.runLog).toBeUndefined()
    expect(jobs.get('purge-conversations')).toBe(purgeConversationsJob)
  })

  test('asks for the limit and the grace date computed from the settings', async () => {
    const { ctx, deps, findPurgeable } = setup([])
    await purgeConversations(ctx, deps)
    expect(findPurgeable).toHaveBeenCalledWith({
      before: new Date('2026-03-01T04:00:00Z'),
      graceBefore: new Date('2026-02-15T04:00:00Z'),
    })
  })

  test('uses a changed retention setting', async () => {
    const { ctx, deps, findPurgeable } = setup([])
    await purgeConversations(
      { ...ctx, settings: { ...ctx.settings, CHAT_RETENTION_DAYS: 7 } },
      deps,
    )
    expect(findPurgeable).toHaveBeenCalledWith(
      expect.objectContaining({ before: new Date('2026-03-24T04:00:00Z') }),
    )
  })

  test('waits for the summary of an eligible conversation that has none', async () => {
    const { ctx, deps, calls, events } = setup([
      candidate('a'),
      candidate('b', { summaryCurrent: false }),
      candidate('c', { eligible: false, summaryCurrent: false }),
    ])
    const result = await purgeConversations(ctx, deps)
    expect(calls).toEqual([['a', 'c']])
    expect(result).toMatchObject({ deleted: 2, skipped: 1 })
    const warn = events.find(e => e.level === 'warn')
    expect(warn?.data).toEqual({ count: 1, conversationIds: ['b'] })
  })

  test('purges past the grace period without a summary and says so', async () => {
    const { ctx, deps, calls, events } = setup([
      candidate('late', { summaryCurrent: false, pastGrace: true }),
    ])
    await purgeConversations(ctx, deps)
    expect(calls).toEqual([['late']])
    expect(
      events.find(e => e.message === 'purged without summary')?.data,
    ).toEqual({
      count: 1,
      conversationIds: ['late'],
    })
  })

  test('works in chunks', async () => {
    const { ctx, deps, calls } = setup(many(250))
    await purgeConversations(ctx, deps)
    expect(calls.map(c => c.length)).toEqual([100, 100, 50])
  })

  test('purges every conversation when the chunk is smaller than the list', async () => {
    const { ctx, deps, calls } = setup(many(3), { chunk: 2 })
    const result = await purgeConversations(ctx, deps)
    expect(calls.map(c => c.length)).toEqual([2, 1])
    expect(result.deleted).toBe(3)
  })

  test('starts no chunk after a stop', async () => {
    const controller = new AbortController()
    const { ctx, deps, calls } = setup(many(4), {
      chunk: 2,
      signal: controller.signal,
    })
    const purge = deps.purge.bind(deps)
    deps.purge = async (ids, input) => {
      const result = await purge(ids, input)
      controller.abort()
      return result
    }
    const result = await purgeConversations(ctx, deps)
    expect(calls).toHaveLength(1)
    expect(result.deleted).toBe(2)
  })

  test('has nothing to do', async () => {
    const { ctx, deps, calls } = setup([])
    const result = await purgeConversations(ctx, deps)
    expect(calls).toEqual([])
    expect(result).toMatchObject({ fetched: 0, deleted: 0, skipped: 0 })
  })

  test('lists at most 20 ids of the waiting conversations and counts all', async () => {
    const waiting = many(30).map(c => ({ ...c, summaryCurrent: false }))
    const { ctx, deps, events } = setup(waiting)
    const result = await purgeConversations(ctx, deps)
    const data = events.find(e => e.level === 'warn')?.data as {
      count: number
      conversationIds: string[]
    }
    expect(data.count).toBe(30)
    expect(data.conversationIds).toHaveLength(20)
    expect(result.skipped).toBe(30)
  })

  test('counts a conversation the data layer skipped', async () => {
    const { ctx, deps } = setup(many(2), { skip: ['c0'] })
    const result = await purgeConversations(ctx, deps)
    expect(result).toMatchObject({ deleted: 1, skipped: 1 })
  })
})
