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
