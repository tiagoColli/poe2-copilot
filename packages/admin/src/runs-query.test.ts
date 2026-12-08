import { describe, expect, test } from 'vitest'
import { parseRunsQuery } from './runs-query.ts'

const NOW = new Date('2026-12-07T12:00:00Z')
const parse = (query: string) => parseRunsQuery(new URLSearchParams(query), NOW)

function issues(query: string) {
  const result = parse(query)
  if (!('issues' in result)) throw new Error('expected issues')
  return result.issues
}

describe('parseRunsQuery', () => {
  test('R1: no query is the last seven days, 200 runs, no children', () => {
    expect(parse('')).toEqual({
      from: new Date('2026-11-30T12:00:00Z'),
      to: NOW,
      now: NOW,
      limit: 200,
    })
  })

  test('R2: every filter is passed through', () => {
    expect(
      parse(
        'job=patch-notes&source=gggtracker&dataset=activity&status=failed&trigger=admin',
      ),
    ).toMatchObject({
      job: 'patch-notes',
      source: 'gggtracker',
      dataset: 'activity',
      status: 'failed',
      trigger: 'admin',
    })
  })

  test('R3: abandoned is a status, a bogus one is an issue', () => {
    expect(parse('status=abandoned')).toMatchObject({ status: 'abandoned' })
    expect(issues('status=bogus')[0]).toMatchObject({ field: 'status' })
  })

  test('R4: a bogus trigger is an issue', () => {
    expect(issues('trigger=bogus')[0]).toMatchObject({ field: 'trigger' })
  })

  test('R5: from takes a date, an offset time, and refuses words', () => {
    expect(parse('from=2026-12-01')).toMatchObject({
      from: new Date('2026-12-01T00:00:00Z'),
    })
    expect(parse('from=2026-12-01T10:00:00%2B02:00')).toMatchObject({
      from: new Date('2026-12-01T08:00:00Z'),
    })
    expect(issues('from=yesterday')[0]).toMatchObject({ field: 'from' })
  })

  test('R6: from equal to or after to is an issue', () => {
    expect(
      issues('from=2026-12-01T00:00:00Z&to=2026-12-01T00:00:00Z')[0],
    ).toMatchObject({ field: 'from', message: 'from must be before to' })
    expect(issues('from=2026-12-03&to=2026-12-02')[0]).toMatchObject({
      message: 'from must be before to',
    })
  })

  test.each(['0', '-1', '501', 'x', '1.5'])(
    'R7: limit=%s is an issue',
    limit => {
      expect(issues(`limit=${limit}`)[0]).toMatchObject({ field: 'limit' })
    },
  )

  test('R7: limit=1 and limit=500 are accepted', () => {
    expect(parse('limit=1')).toMatchObject({ limit: 1 })
    expect(parse('limit=500')).toMatchObject({ limit: 500 })
  })

  test('R8: an empty source is none, an absent one is no filter', () => {
    expect(parse('source=')).toMatchObject({ source: null })
    expect(parse('')).not.toHaveProperty('source')
  })

  test('R9: an unknown filter key is refused, naming it', () => {
    expect(issues('jobb=x')[0]).toEqual({
      field: 'jobb',
      message: 'unknown filter jobb',
    })
  })

  test('R10: a repeated key is refused', () => {
    expect(issues('job=a&job=b')[0]).toEqual({
      field: 'job',
      message: 'job given twice',
    })
  })

  test('R11: includeChildren is true or false', () => {
    expect(parse('includeChildren=true')).toMatchObject({
      includeChildren: true,
    })
    expect(parse('includeChildren=false')).toMatchObject({
      includeChildren: false,
    })
    expect(issues('includeChildren=yes')[0]).toMatchObject({
      field: 'includeChildren',
    })
  })

  test('an empty job is an issue, not every job', () => {
    expect(issues('job=')).toEqual([
      { field: 'job', message: 'job must not be empty' },
    ])
  })

  test('a to that is not a date is an issue naming to', () => {
    expect(issues('to=yesterday')).toEqual([
      expect.objectContaining({ field: 'to' }),
    ])
  })

  test('a from in the future with no to is after now and refused', () => {
    expect(issues('from=2026-12-08')).toEqual([
      { field: 'from', message: 'from must be before to' },
    ])
  })

  test('R12: only to gives the week before it', () => {
    expect(parse('to=2026-11-01')).toMatchObject({
      from: new Date('2026-10-25T00:00:00Z'),
      to: new Date('2026-11-01T00:00:00Z'),
    })
  })

  test('R13: the same day twice is refused, and from=D&to=D+1 is one day', () => {
    expect(issues('from=2026-12-01&to=2026-12-01')[0]).toMatchObject({
      message: 'from must be before to',
    })
    expect(parse('from=2026-12-01&to=2026-12-02')).toMatchObject({
      from: new Date('2026-12-01T00:00:00Z'),
      to: new Date('2026-12-02T00:00:00Z'),
    })
  })
})
