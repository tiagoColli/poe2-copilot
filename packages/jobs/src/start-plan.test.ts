import { createHash } from 'node:crypto'
import { createRedactor } from '@poe2/core'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { defineJob, type Job } from './define.ts'
import { createJobList } from './list.ts'
import {
  isRefusal,
  planStart,
  type StartOptions,
  type StartPlan,
  type StartRefusal,
} from './start-plan.ts'

const NOW = new Date(Date.UTC(2026, 0, 1))

const feed = defineJob({
  name: 'feed',
  description: 'feed',
  data: z.object({}),
  source: 'gggtracker',
  dataset: 'activity',
  handler: () => null,
})
const noop = defineJob({
  name: 'noop',
  description: 'noop',
  data: z.object({}),
  handler: () => null,
})
const video = defineJob({
  name: 'video',
  description: 'video',
  data: z.object({
    id: z.string(),
    token: z.string().optional(),
    note: z.string().optional(),
  }),
  source: 'youtube',
  dataset: 'summary',
  chat: true,
  runKey: data => data.id,
  handler: () => null,
})
const purge = defineJob({
  name: 'purge',
  description: 'purge',
  data: z.object({}),
  runLog: false,
  handler: () => null,
})

function keyed(runKey: (data: { id: string }) => string, name = 'keyed') {
  return defineJob({
    name,
    description: name,
    data: z.object({ id: z.string() }),
    runKey,
    handler: () => null,
  })
}

const jobs = createJobList([feed, noop, video, purge])

const options: StartOptions = {
  trigger: 'cli',
  by: 'tiago',
  scope: 'all',
  now: NOW,
  redactor: createRedactor({ API_KEY: 'sekrit-value-123' }),
}

function plan(
  name: string,
  params: unknown,
  overrides: Partial<StartOptions> = {},
  list = jobs,
): StartPlan {
  const result = planStart(list, name, params, { ...options, ...overrides })
  if (isRefusal(result)) throw new Error(`refused: ${result.message}`)
  return result
}

function refused(
  name: string,
  params: unknown,
  overrides: Partial<StartOptions> = {},
  list = jobs,
): StartRefusal {
  const result = planStart(list, name, params, { ...options, ...overrides })
  if (!isRefusal(result)) throw new Error('expected a refusal')
  return result
}

const lockParts = (p: StartPlan) => JSON.parse(p.lockKey) as unknown[]

const digest = (key: string) => createHash('sha256').update(key).digest('hex')

describe('planStart: the key', () => {
  test('K1 a job with a source and dataset is keyed by them', () => {
    const p = plan('feed', {})
    expect(lockParts(p)).toEqual([['gggtracker', 'activity'], null])
    expect(p.key).toEqual({
      job: 'feed',
      source: 'gggtracker',
      dataset: 'activity',
      runKey: null,
    })
  })

  test('K2 a job with neither is keyed by its name alone', () => {
    const p = plan('noop', {})
    expect(lockParts(p)).toEqual([['noop'], null])
    expect(p.key).toEqual({
      job: 'noop',
      source: null,
      dataset: null,
      runKey: null,
    })
  })

  test('K3 a job with runKey adds its sha256 to the key, the lock and the queued run', () => {
    const p = plan('video', { id: 'x1' })
    expect(lockParts(p)).toEqual([['youtube', 'summary'], digest('x1')])
    expect(p.key.runKey).toBe(digest('x1'))
    expect(p.queue.runKey).toBe(digest('x1'))
  })

  test('K4 the lock key is JSON, so separators in names cannot collide', () => {
    const job = (name: string, source: string, dataset: string) =>
      defineJob({
        name,
        description: name,
        data: z.object({}),
        source,
        dataset,
        handler: () => null,
      })
    const list = createJobList([job('one', 'a|b', 'c'), job('two', 'a', 'b|c')])
    expect(plan('one', {}, {}, list).lockKey).not.toBe(
      plan('two', {}, {}, list).lockKey,
    )
  })
})

describe('planStart: refusals', () => {
  test.each([
    ['a NUL byte', 'a\u0000b'],
    ['a lone surrogate', 'a\uDC00b'],
  ])(
    'K18 a param holding %s is refused as invalid params, naming the field',
    (_, bad) => {
      const r = refused('video', { id: 'a', note: bad })
      expect(r).toEqual({
        refused: 'invalid_params',
        message: 'invalid params for job video',
        issues: [
          {
            path: ['note'],
            message: 'not valid text (NUL or a lone surrogate)',
          },
        ],
      })
    },
  )

  const tagged = defineJob({
    name: 'tagged',
    description: 'tagged',
    data: z.object({ tags: z.record(z.string(), z.string()) }),
    handler: () => null,
  })

  test.each([
    [
      'a key holding a NUL byte',
      { 'a\u0000b': 'x' },
      ['tags'],
      'a key is not valid text (NUL or a lone surrogate)',
    ],
    [
      'a key holding a lone surrogate',
      { 'a\uDC00b': 'x' },
      ['tags'],
      'a key is not valid text (NUL or a lone surrogate)',
    ],
    [
      'a nested value holding a NUL byte',
      { a: 'x\u0000' },
      ['tags', 'a'],
      'not valid text (NUL or a lone surrogate)',
    ],
  ])('K19 %s is refused as invalid params', (_, tags, path, message) => {
    const r = refused('tagged', { tags }, {}, createJobList([tagged]))
    expect(r).toEqual({
      refused: 'invalid_params',
      message: 'invalid params for job tagged',
      issues: [{ path, message }],
    })
  })

  test('K5 params that fail the schema are refused with zod issues', () => {
    const r = refused('video', { id: 3 })
    expect(r).toMatchObject({
      refused: 'invalid_params',
      message: 'invalid params for job video',
    })
    expect(r.issues).toEqual([
      { path: ['id'], message: expect.any(String) as string },
    ])
  })

  test('K6 an unknown top-level key is refused', () => {
    const r = refused('video', { id: 'x', extra: 'text' })
    expect(r.refused).toBe('invalid_params')
    expect(r.issues?.[0]?.message).toMatch(/extra/)
  })

  test('K7 a job that writes no run log cannot start on demand', () => {
    expect(refused('purge', {})).toEqual({
      refused: 'not_on_demand',
      message: 'job purge writes no run log, so it cannot be started on demand',
    })
  })

  test('K8 in the chat scope a non-chat job reads as unknown, like a missing one', () => {
    const hidden = refused('feed', {}, { scope: 'chat' })
    const missing = refused('nope', {}, { scope: 'chat' })
    expect(hidden).toEqual({
      refused: 'unknown_job',
      message: 'unknown job: feed',
    })
    expect(missing).toEqual({
      refused: 'unknown_job',
      message: 'unknown job: nope',
    })
    expect(plan('video', { id: 'a' }, { scope: 'chat' }).job).toBe(video)
  })

  test.each([
    ['empty', () => '', /it is empty/],
    ['201 chars', () => 'k'.repeat(201), /longer than 200 characters/],
    [
      'throws',
      () => {
        throw new Error('no id')
      },
      /no id/,
    ],
    ['holding a NUL', () => 'a\u0000b', /it is not valid text/],
    ['holding a lone surrogate', () => 'a\uD800b', /it is not valid text/],
  ])('K9 a runKey that is %s is a bad_run_key naming the job', (_, fn, why) => {
    const list = createJobList([keyed(fn)])
    const r = refused('keyed', { id: 'a' }, {}, list)
    expect(r.refused).toBe('bad_run_key')
    expect(r.message).toMatch(/^job keyed gave a bad run key: /)
    expect(r.message).toMatch(why)
  })

  test('K9 a runKey of exactly 200 chars is accepted', () => {
    const list = createJobList([keyed(() => 'k'.repeat(200))])
    expect(plan('keyed', { id: 'a' }, {}, list).key.runKey).toBe(
      digest('k'.repeat(200)),
    )
  })

  test.each([[[1]], ['x'], [null]])('K15 params %j are refused', params => {
    expect(refused('feed', params).refused).toBe('invalid_params')
  })
})

describe('planStart: who and what', () => {
  test('K10 a NUL in by is removed', () => {
    const p = plan('feed', {}, { by: 'ti\u0000ago' })
    expect(p.data._run).toEqual({ trigger: 'cli', by: 'tiago' })
    expect(p.queue.startedBy).toBe('tiago')
  })

  test('K11 by is cut to 200 characters', () => {
    const p = plan('feed', {}, { by: 'a'.repeat(250) })
    expect(p.queue.startedBy).toBe('a'.repeat(200))
  })

  test('K17 the cut never splits a surrogate pair', () => {
    const p = plan('feed', {}, { by: `${'a'.repeat(199)}😀` })
    expect(p.queue.startedBy).toBe('a'.repeat(199))
  })

  test('K12 without by, _run has no by', () => {
    const p = plan('feed', {}, { by: null })
    expect(p.data._run).toEqual({ trigger: 'cli' })
    expect(p.queue.startedBy).toBeNull()
  })

  test('K13 a secret in a renamed field is redacted in the queued params, the pg-boss data keeps it as given', () => {
    const p = plan('video', { id: 'a', note: 'sekrit-value-123' })
    expect(p.queue.params).toEqual({ id: 'a', note: '[REDACTED]' })
    expect(p.data).toMatchObject({ id: 'a', note: 'sekrit-value-123' })
  })

  test('K20 a secret in the run key never reaches the lock, the lookup or the queued run; the pg-boss data keeps it as given', () => {
    const p = plan('video', { id: 'sekrit-value-123' })
    const stored = JSON.stringify([p.lockKey, p.key, p.queue.runKey])
    expect(stored).not.toContain('sekrit-value-123')
    expect(p.queue.runKey).toBe(digest('sekrit-value-123'))
    expect(p.data).toMatchObject({ id: 'sekrit-value-123' })
  })

  test('K21 URL run keys that differ only in their query stay different', () => {
    const page = (n: number) =>
      plan('video', { id: `https://h.test/guide?page=${String(n)}` })
    expect(page(1).key.runKey).not.toBe(page(2).key.runKey)
    expect(page(1).lockKey).not.toBe(page(2).lockKey)
  })

  test('K14 undefined params are {}', () => {
    const p = plan('feed', undefined)
    expect(p.data).toEqual({ _run: { trigger: 'cli', by: 'tiago' } })
    expect(p.queue.params).toEqual({})
  })

  test('K16 the trigger goes to _run and to the queued run', () => {
    const p = plan('video', { id: 'a' }, { trigger: 'tool', by: null })
    expect(p.data).toEqual({ id: 'a', _run: { trigger: 'tool' } })
    expect(p.queue).toEqual({
      job: 'video',
      source: 'youtube',
      dataset: 'summary',
      trigger: 'tool',
      startedBy: null,
      params: { id: 'a' },
      startedAt: NOW,
      runKey: digest('a'),
    })
  })

  test('the plan carries the job it will send', () => {
    const p = plan('noop', {})
    expect(p.job).toBe(noop satisfies Job)
  })
})
