import { describe, expect, test } from 'vitest'
import { jobs } from './index.ts'
import { noop } from './noop.ts'
import { testJobContext } from './test-context.ts'

describe('noop', () => {
  test('noop writes one info event and a zero skipped count through ctx.run', async () => {
    const ctx = testJobContext({ jobId: 'job-1' })
    expect(await noop.handler(noop.data.parse({}), ctx)).toEqual({ ok: true })
    const { run, events } = await ctx.closeRun()
    expect(run).toMatchObject({
      status: 'succeeded',
      fetched: 0,
      upserted: 0,
      deleted: 0,
      skipped: 0,
    })
    expect(events).toEqual([
      expect.objectContaining({
        level: 'info',
        step: 'noop',
        message: 'nothing to do',
        data: null,
      }),
    ])
  })

  test('is in the jobs list, accepts {}, is scheduled hourly and has no source or dataset', () => {
    expect(jobs.get('noop')).toBe(noop)
    expect(noop.data.safeParse({}).success).toBe(true)
    expect(noop.cron).toBe('0 * * * *')
    expect(noop.source).toBeUndefined()
    expect(noop.dataset).toBeUndefined()
  })
})
