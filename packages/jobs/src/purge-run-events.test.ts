import { purgeRunEvents } from '@poe2/db'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { jobs } from './index.ts'
import { purgeRunEventsJob } from './purge-run-events.ts'
import { testJobContext } from './test-context.ts'

vi.mock('@poe2/db', async importOriginal => ({
  ...(await importOriginal<typeof import('@poe2/db')>()),
  purgeRunEvents: vi.fn(() => Promise.resolve(7)),
}))

afterEach(() => {
  vi.useRealTimers()
  vi.mocked(purgeRunEvents).mockClear()
})

describe('purge-run-events', () => {
  test('purge-run-events is scheduled daily, has runLog false and deletes events older than 30 days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-03-31T03:30:00.000Z'))
    const db = { fake: true } as never
    const ctx = testJobContext({ db })
    expect(
      await purgeRunEventsJob.handler(purgeRunEventsJob.data.parse({}), ctx),
    ).toEqual({ deleted: 7 })
    expect(vi.mocked(purgeRunEvents).mock.calls).toEqual([
      [db, new Date('2026-03-01T03:30:00.000Z')],
    ])
    expect(purgeRunEventsJob.cron).toBe('30 3 * * *')
    expect(purgeRunEventsJob.runLog).toBe(false)
    expect(jobs.get('purge-run-events')).toBe(purgeRunEventsJob)
    vi.useRealTimers()
    expect(ctx.runStore.runs()[0]?.status).toBe('running')
    expect((await ctx.closeRun()).events).toEqual([])
  })
})
