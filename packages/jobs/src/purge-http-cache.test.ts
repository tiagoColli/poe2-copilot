import { createLogger } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { purgeExpiredHttpCache } from '@poe2/db'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { jobs } from './index.ts'
import { purgeHttpCacheJob } from './purge-http-cache.ts'
import { testJobContext } from './test-context.ts'

vi.mock('@poe2/db', async importOriginal => ({
  ...(await importOriginal<typeof import('@poe2/db')>()),
  purgeExpiredHttpCache: vi.fn(() => Promise.resolve(7)),
}))

afterEach(() => {
  vi.mocked(purgeExpiredHttpCache).mockReset()
  vi.mocked(purgeExpiredHttpCache).mockResolvedValue(7)
})

describe('purge-http-cache', () => {
  test('purge-http-cache is scheduled daily at 03:45, keeps its run log, and counts, logs and returns what purgeExpiredHttpCache deleted', async () => {
    const db = { fake: true } as never
    const out = capture()
    const logger = createLogger(
      { level: 'info', nodeEnv: 'test', secrets: {} },
      out.stream,
    )
    const ctx = testJobContext({ db, logger })
    expect(
      await purgeHttpCacheJob.handler(purgeHttpCacheJob.data.parse({}), ctx),
    ).toEqual({ deleted: 7 })
    expect(vi.mocked(purgeExpiredHttpCache).mock.calls).toEqual([[db]])
    expect(purgeHttpCacheJob.cron).toBe('45 3 * * *')
    expect(purgeHttpCacheJob.runLog).toBeUndefined()
    expect(jobs.get('purge-http-cache')).toBe(purgeHttpCacheJob)
    const stored = await ctx.closeRun()
    expect(stored.run.deleted).toBe(7)
    expect(stored.events).toEqual([])
    expect(
      out.lines().filter(line => line.msg === 'http cache purged'),
    ).toEqual([expect.objectContaining({ deleted: 7 })])
  })

  test('purge-http-cache with nothing expired returns and counts zero', async () => {
    vi.mocked(purgeExpiredHttpCache).mockResolvedValue(0)
    const ctx = testJobContext({ db: {} as never })
    expect(
      await purgeHttpCacheJob.handler(purgeHttpCacheJob.data.parse({}), ctx),
    ).toEqual({ deleted: 0 })
    const stored = await ctx.closeRun()
    expect(stored.run.status).toBe('succeeded')
    expect(stored.run.deleted).toBe(0)
  })

  test('purge-http-cache takes no data and ignores extra keys', () => {
    expect(purgeHttpCacheJob.data.parse({})).toEqual({})
    expect(purgeHttpCacheJob.data.parse({ x: 1 })).toEqual({})
  })
})
