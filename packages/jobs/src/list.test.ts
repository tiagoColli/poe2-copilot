import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { DEFAULT_RETRY, defineJob, resolveRetry } from './define.ts'
import { createJobList } from './list.ts'

function named(name: string, extra: { cron?: string } = {}) {
  return defineJob({
    name,
    description: `job ${name}`,
    data: z.object({}),
    ...extra,
    handler: () => name,
  })
}

describe('createJobList', () => {
  test('rejects duplicate job names', () => {
    expect(() => createJobList([named('a'), named('a')])).toThrow(
      'duplicate job name: a',
    )
  })

  test.each(['Patch_Notes', '-x', '', 'a'.repeat(64), '1abc'])(
    'rejects the invalid name %j',
    name => {
      expect(() => createJobList([named(name)])).toThrow(
        `invalid job name: ${name}`,
      )
    },
  )

  test.each(['patch-notes', 'a', `a${'b'.repeat(62)}`])(
    'accepts the name %j',
    name => {
      expect(createJobList([named(name)]).get(name)?.name).toBe(name)
    },
  )

  test('lists jobs in order, frozen, and finds them by name', () => {
    const list = createJobList([named('b'), named('a')])
    expect(list.list().map(job => job.name)).toEqual(['b', 'a'])
    expect(Object.isFrozen(list.list())).toBe(true)
    expect(list.get('a')?.description).toBe('job a')
    expect(list.get('missing')).toBeUndefined()
  })

  test('rejects a cron job whose data schema rejects {}', () => {
    const job = defineJob({
      name: 'counted',
      description: 'needs n',
      data: z.object({ n: z.number() }),
      cron: '0 * * * *',
      handler: () => null,
    })
    expect(() => createJobList([job])).toThrow(
      'job "counted" has a cron but its data schema rejects {}',
    )
  })

  test('accepts a cron job whose data schema fills {} with defaults', () => {
    const job = defineJob({
      name: 'counted',
      description: 'n defaults to 1',
      data: z.object({ n: z.number().default(1) }),
      cron: '0 * * * *',
      handler: () => null,
    })
    expect(createJobList([job]).get('counted')).toBe(job)
  })

  test('a job without a cron may require data', () => {
    const job = defineJob({
      name: 'counted',
      description: 'needs n',
      data: z.object({ n: z.number() }),
      handler: () => null,
    })
    expect(createJobList([job]).get('counted')).toBe(job)
  })
})

describe('resolveRetry', () => {
  test('without retry options gives the full default set', () => {
    expect(resolveRetry(named('a'))).toEqual({
      retryLimit: 2,
      retryDelay: 1,
      retryBackoff: true,
      retryDelayMax: null,
      expireInSeconds: 900,
    })
    expect(resolveRetry({})).toEqual(DEFAULT_RETRY)
  })

  test('applies the given options over the defaults', () => {
    expect(
      resolveRetry({ retry: { retryBackoff: false, retryLimit: 0 } }),
    ).toEqual({
      retryLimit: 0,
      retryDelay: 1,
      retryBackoff: false,
      retryDelayMax: null,
      expireInSeconds: 900,
    })
  })
})

describe('createJobList: run log fields', () => {
  test('rejects a data schema that uses the reserved key _run', () => {
    const job = defineJob({
      name: 'x',
      description: 'x',
      data: z.object({ _run: z.any() }),
      handler: () => null,
    })
    expect(() => createJobList([job])).toThrow(
      'job "x" data must not use the reserved key _run',
    )
  })

  test.each([{ source: 'ninja' }, { dataset: 'mods' }])(
    'rejects runLog false with %j',
    extra => {
      const job = defineJob({
        name: 'x',
        description: 'x',
        data: z.object({}),
        runLog: false,
        ...extra,
        handler: () => null,
      })
      expect(() => createJobList([job])).toThrow(
        'job "x" has runLog false, so it cannot set a source or dataset',
      )
    },
  )

  test('accepts source and dataset when runLog is absent', () => {
    const job = defineJob({
      name: 'x',
      description: 'x',
      data: z.object({}),
      source: 'ninja',
      dataset: 'mods',
      handler: () => null,
    })
    expect(createJobList([job]).get('x')).toBe(job)
  })

  test('the shipped list is noop, purge-run-events, refresh-reference, patch-notes, leagues and trade2-reference, and only the purge writes no run', async () => {
    const { jobs } = await import('./index.ts')
    expect(jobs.list().map(job => job.name)).toEqual([
      'noop',
      'purge-run-events',
      'refresh-reference',
      'patch-notes',
      'leagues',
      'trade2-reference',
    ])
    expect(jobs.get('purge-run-events')?.runLog).toBe(false)
    expect(jobs.get('noop')?.runLog).toBeUndefined()
    expect(jobs.get('refresh-reference')?.runLog).toBeUndefined()
  })

  test('the job list holds patch-notes with a cron and no patch-notes-paste', async () => {
    const { jobs } = await import('./index.ts')
    const feed = jobs.get('patch-notes')
    expect(feed).toMatchObject({
      cron: '17 * * * *',
      source: 'gggtracker',
      dataset: 'activity',
      retry: { retryLimit: 0, expireInSeconds: 1800 },
    })
    expect(feed?.data.safeParse({}).success).toBe(true)
    expect(jobs.get('patch-notes-paste')).toBeUndefined()
  })
})
