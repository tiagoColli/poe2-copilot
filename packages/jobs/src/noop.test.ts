import { createLogger } from '@poe2/core'
import { describe, expect, test } from 'vitest'
import type { JobContext } from './define.ts'
import { jobs } from './index.ts'
import { noop } from './noop.ts'

const ctx: JobContext = {
  logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
  jobId: 'job-1',
  retryCount: 0,
  signal: new AbortController().signal,
}

describe('noop', () => {
  test('noop returns { ok: true } and is in the jobs list', async () => {
    expect(await noop.handler(noop.data.parse({}), ctx)).toEqual({ ok: true })
    expect(jobs.get('noop')).toBe(noop)
  })

  test('accepts {} and is scheduled hourly', () => {
    expect(noop.data.safeParse({}).success).toBe(true)
    expect(noop.cron).toBe('0 * * * *')
  })
})
