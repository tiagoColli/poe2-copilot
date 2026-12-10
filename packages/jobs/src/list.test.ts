import { createRedactor } from '@poe2/core'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { DEFAULT_RETRY, defineJob, resolveRetry } from './define.ts'
import { createJobList } from './list.ts'
import { isRefusal, planStart } from './start-plan.ts'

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

  test('the shipped list is noop, purge-run-events, purge-http-cache, fill-model-call-costs, summarize-conversations, purge-conversations, refresh-reference, refresh-tree, patch-notes, leagues, trade2-reference and the three manual jobs, and only purge-run-events writes no run', async () => {
    const { jobs } = await import('./index.ts')
    expect(jobs.list().map(job => job.name)).toEqual([
      'noop',
      'purge-run-events',
      'purge-http-cache',
      'fill-model-call-costs',
      'summarize-conversations',
      'purge-conversations',
      'refresh-reference',
      'refresh-tree',
      'patch-notes',
      'leagues',
      'trade2-reference',
      'patch-notes-paste',
      'set-game-version',
      'set-league-start',
    ])
    expect(
      jobs
        .list()
        .filter(job => job.runLog === false)
        .map(job => job.name),
    ).toEqual(['purge-run-events'])
  })

  test('refresh-tree has no schedule of its own', async () => {
    const { jobs } = await import('./index.ts')
    const tree = jobs.get('refresh-tree')
    expect(tree?.cron).toBeUndefined()
    expect(tree).toMatchObject({ source: 'tree-export' })
    expect(tree?.data.parse({})).toEqual({})
  })

  test('refresh-tree can be started on demand with no params', async () => {
    const { jobs } = await import('./index.ts')
    const plan = planStart(jobs, 'refresh-tree', undefined, {
      trigger: 'cli',
      by: 'tiago',
      scope: 'all',
      now: new Date(0),
      redactor: createRedactor({}),
    })
    expect(isRefusal(plan)).toBe(false)
    expect(plan).toMatchObject({
      key: { job: 'refresh-tree', source: 'tree-export', runKey: null },
      data: { _run: { trigger: 'cli', by: 'tiago' } },
    })
  })

  test('the job list holds patch-notes with a cron, and patch-notes-paste without one', async () => {
    const { jobs } = await import('./index.ts')
    const feed = jobs.get('patch-notes')
    expect(feed).toMatchObject({
      cron: '17 * * * *',
      source: 'gggtracker',
      dataset: 'activity',
      retry: { retryLimit: 0, expireInSeconds: 1800 },
    })
    expect(feed?.data.safeParse({}).success).toBe(true)
    expect(jobs.get('patch-notes-paste')).toMatchObject({ source: 'manual' })
    expect(jobs.get('patch-notes-paste')?.cron).toBeUndefined()
  })
})

describe('createJobList: on demand', () => {
  const video = defineJob({
    name: 'video',
    description: 'summarize one video',
    data: z.object({ id: z.string(), lang: z.string().default('en') }),
    source: 'youtube',
    dataset: 'summary',
    chat: true,
    runKey: data => data.id,
    handler: () => null,
  })
  const feed = defineJob({
    name: 'feed',
    description: 'read the feed',
    data: z.object({}),
    cron: '0 * * * *',
    handler: () => null,
  })
  const purge = defineJob({
    name: 'purge',
    description: 'purge old events',
    data: z.object({}),
    runLog: false,
    handler: () => null,
  })

  test('info gives every job params as JSON Schema', () => {
    const info = createJobList([video, feed, purge]).info()

    expect(info.map(job => job.name)).toEqual(['video', 'feed', 'purge'])
    expect(info[0]).toMatchObject({
      name: 'video',
      description: 'summarize one video',
      cron: null,
      source: 'youtube',
      dataset: 'summary',
      chat: true,
      onDemand: true,
      params: {
        type: 'object',
        properties: { id: { type: 'string' }, lang: { type: 'string' } },
        required: ['id'],
      },
    })
    expect(info[1]).toMatchObject({
      cron: '0 * * * *',
      source: null,
      dataset: null,
      chat: false,
      onDemand: true,
    })
  })

  test('a job whose params cannot be shown as JSON Schema is refused, naming the job', () => {
    const job = defineJob({
      name: 'dated',
      description: 'x',
      data: z.object({ when: z.date() }),
      handler: () => null,
    })
    expect(() => createJobList([job])).toThrow(
      /^job "dated" params cannot be shown as JSON Schema: /,
    )
  })

  test('a chat job that writes no run log is refused', () => {
    const job = defineJob({ ...purge, chat: true })
    expect(() => createJobList([job])).toThrow(
      'job "purge" has runLog false, so it cannot be a chat job',
    )
  })

  test('a job that writes no run log is not on demand', () => {
    const [info] = createJobList([purge]).info()
    expect(info).toMatchObject({ chat: false, onDemand: false })
  })

  test('info is the same frozen list on every call', () => {
    const list = createJobList([video])
    expect(list.info()).toBe(list.info())
    expect(Object.isFrozen(list.info())).toBe(true)
  })
})
