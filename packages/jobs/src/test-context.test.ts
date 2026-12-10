import { createLogger } from '@poe2/core'
import { poeNinja } from '@poe2/sources'
import { describe, expect, test } from 'vitest'
import type { JobContext } from './define.ts'
import { testJobContext } from './test-context.ts'

describe('testJobContext', () => {
  test('an override replaces the default', () => {
    const logger = createLogger({
      level: 'silent',
      nodeEnv: 'test',
      secrets: {},
    })
    const sources: JobContext['sources'] = {
      fetch: () => Promise.reject(new Error('mine')),
      fetchRaw: () => Promise.reject(new Error('mine')),
      parse: () => {
        throw new Error('mine')
      },
    }
    const db = { mine: true } as unknown as JobContext['db']
    const ctx = testJobContext({ jobId: 'job-9', logger, sources, db })
    expect(ctx.jobId).toBe('job-9')
    expect(ctx.logger).toBe(logger)
    expect(ctx.sources).toBe(sources)
    expect(ctx.db).toBe(db)
  })

  test('without overrides the settings are the defaults and an override replaces them', () => {
    expect(testJobContext().settings).toEqual({
      CHAT_SUMMARY_QUIET_MINUTES: 30,
      CHAT_SUMMARY_BATCH: 10,
      CHAT_RETENTION_DAYS: 30,
      CHAT_PURGE_GRACE_DAYS: 14,
      MEMORY_MAX_PROPOSALS: 5,
      MEMORY_REVIEWS_PER_USER_PER_DAY: 5,
      MEMORY_MAX_ENTRIES: 20,
    })
    const mine = {
      CHAT_SUMMARY_QUIET_MINUTES: 5,
      CHAT_SUMMARY_BATCH: 2,
      CHAT_RETENTION_DAYS: 7,
      CHAT_PURGE_GRACE_DAYS: 1,
      MEMORY_MAX_PROPOSALS: 5,
      MEMORY_REVIEWS_PER_USER_PER_DAY: 5,
      MEMORY_MAX_ENTRIES: 20,
    }
    expect(testJobContext({ settings: mine }).settings).toBe(mine)
  })

  test('without overrides the http client, the sources and the database say they are missing', async () => {
    const ctx = testJobContext()
    await expect(
      ctx.http.getCached('poe-ninja', 'https://h.test/'),
    ).rejects.toThrow('this test context has no http client')
    await expect(ctx.sources.fetchRaw(poeNinja, 'leagues', {})).rejects.toThrow(
      'this test context has no sources',
    )
    expect(() => ctx.db.execute('select 1')).toThrow(
      'this test context has no database',
    )
  })

  test('the default raw store says the test context has none', async () => {
    const { rawStore } = testJobContext()
    const bytes = Buffer.from('x')
    await expect(
      rawStore.put('poe-ninja', 'leagues', null, bytes, {
        contentType: 'application/json',
      }),
    ).rejects.toThrow('this test context has no raw store')
    await expect(rawStore.get('a'.repeat(64))).rejects.toThrow(
      'this test context has no raw store',
    )
    await expect(
      rawStore.sameAsLast('poe-ninja', 'leagues', 'a'.repeat(64)),
    ).rejects.toThrow('this test context has no raw store')
  })
})

describe('testJobContext: the run log', () => {
  test('ctx.run writes to the returned memory store, read back by closeRun', async () => {
    const ctx = testJobContext()
    await ctx.run.event('info', 'step', 'hello', { n: 1 })
    ctx.run.count({ skipped: 2 })
    ctx.run.setLabel('0.3.1')
    const { run, events } = await ctx.closeRun()
    expect(run).toMatchObject({
      status: 'succeeded',
      skipped: 2,
      sourceVersion: '0.3.1',
    })
    expect(events).toEqual([
      expect.objectContaining({
        level: 'info',
        step: 'step',
        message: 'hello',
        data: { n: 1 },
      }),
    ])
    expect(ctx.runStore.runs()).toHaveLength(1)
  })

  test('each context has its own store', async () => {
    const a = testJobContext()
    const b = testJobContext()
    await a.run.event('info', 's', 'only a')
    await a.closeRun()
    expect(b.runStore.runs()[0]?.id).not.toBe(a.runStore.runs()[0]?.id)
    expect((await b.closeRun()).events).toEqual([])
  })
})
