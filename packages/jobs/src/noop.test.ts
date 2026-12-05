import { describe, expect, test } from 'vitest'
import { jobs } from './index.ts'
import { noop } from './noop.ts'
import { testJobContext } from './test-context.ts'

const ctx = testJobContext({ jobId: 'job-1' })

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
