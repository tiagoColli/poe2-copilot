import { describe, expect, test } from 'vitest'
import { readRunMeta } from './run-meta.ts'

const cron = { trigger: 'cron', by: null }

describe('readRunMeta', () => {
  test('{} is a cron run with no data left over', () => {
    expect(readRunMeta({})).toEqual({ meta: cron, rest: {} })
  })

  test.each([null, undefined])(
    'data %j from a schedule is a cron run with data {}',
    raw => {
      expect(readRunMeta(raw)).toEqual({ meta: cron, rest: {} })
    },
  )

  test('takes trigger and by out of _run and leaves the rest', () => {
    expect(
      readRunMeta({ _run: { trigger: 'cli', by: 'tiago' }, n: 1 }),
    ).toEqual({ meta: { trigger: 'cli', by: 'tiago' }, rest: { n: 1 } })
  })

  test('by is null when _run has none', () => {
    expect(readRunMeta({ _run: { trigger: 'admin' } })).toEqual({
      meta: { trigger: 'admin', by: null },
      rest: {},
    })
  })

  test.each([
    { trigger: 'nope' },
    'cli',
    { trigger: 'tool', by: 'x'.repeat(201) },
    { trigger: 'cli', by: 5 },
    null,
  ])('an invalid _run %j is a problem, read as cron', value => {
    expect(readRunMeta({ _run: value, n: 2 })).toEqual({
      meta: cron,
      rest: { n: 2 },
      problem: { value },
    })
  })

  test('by of exactly 200 characters is accepted', () => {
    const by = 'x'.repeat(200)
    expect(readRunMeta({ _run: { trigger: 'tool', by } }).meta).toEqual({
      trigger: 'tool',
      by,
    })
  })

  test.each([[[1, 2]], ['text'], [7]])(
    'data %j that is not an object is a cron run, passed on as it is',
    raw => {
      expect(readRunMeta(raw)).toEqual({ meta: cron, rest: raw })
    },
  )

  test('an array that carries a _run key is not read as run metadata', () => {
    const raw = Object.assign([1, 2], { _run: { trigger: 'cli' } })
    const read = readRunMeta(raw)
    expect(read.meta).toEqual(cron)
    expect(read.rest).toBe(raw)
  })

  test('extra keys inside _run are ignored', () => {
    expect(readRunMeta({ _run: { trigger: 'cli', extra: 1 } })).toEqual({
      meta: { trigger: 'cli', by: null },
      rest: {},
    })
  })

  test('does not change the data it is given', () => {
    const raw = { _run: { trigger: 'cli' }, n: 1 }
    readRunMeta(raw)
    expect(raw).toEqual({ _run: { trigger: 'cli' }, n: 1 })
  })
})
