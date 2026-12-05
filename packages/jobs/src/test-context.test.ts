import { createLogger } from '@poe2/core'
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
    }
    const ctx = testJobContext({
      jobId: 'job-9',
      retryCount: 2,
      logger,
      sources,
    })
    expect(ctx).toMatchObject({ jobId: 'job-9', retryCount: 2 })
    expect(ctx.logger).toBe(logger)
    expect(ctx.sources).toBe(sources)
  })

  test('without overrides the http client, the sources and the database say they are missing', async () => {
    const ctx = testJobContext()
    await expect(
      ctx.http.getCached('poe-ninja', 'https://h.test/'),
    ).rejects.toThrow('this test context has no http client')
    expect(() => ctx.db.execute('select 1')).toThrow(
      'this test context has no database',
    )
  })
})
