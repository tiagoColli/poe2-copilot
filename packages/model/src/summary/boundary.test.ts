import { describe, expect, test } from 'vitest'
import { boundaryOnPath, summaryMessages } from './boundary.ts'

const path = ['a', 'b', 'c', 'd'].map(id => ({ id }))

describe('boundaryOnPath', () => {
  test('is the index of the boundary on the path', () => {
    expect(boundaryOnPath(path, 'c')).toBe(2)
  })

  test.each([[null], [undefined], ['x']])(
    'is undefined for a boundary that is %s',
    boundary => {
      expect(boundaryOnPath(path, boundary)).toBeUndefined()
    },
  )
})

describe('summaryMessages', () => {
  test('returns the summary and the messages after a valid boundary', () => {
    expect(summaryMessages(path, { summary: 'S', boundaryId: 'b' })).toEqual({
      summary: 'S',
      messages: [{ id: 'c' }, { id: 'd' }],
    })
  })

  test('returns the whole path for a boundary off the path', () => {
    expect(summaryMessages(path, { summary: 'S', boundaryId: 'gone' })).toEqual(
      { summary: undefined, messages: path },
    )
  })

  test('returns the whole path when there is no summary or no boundary', () => {
    expect(summaryMessages(path, undefined)).toEqual({
      summary: undefined,
      messages: path,
    })
    expect(summaryMessages(path, { summary: null, boundaryId: 'b' })).toEqual({
      summary: undefined,
      messages: path,
    })
    expect(summaryMessages(path, { summary: 'S', boundaryId: null })).toEqual({
      summary: undefined,
      messages: path,
    })
  })

  test('returns nothing after a boundary on the last message', () => {
    expect(summaryMessages(path, { summary: 'S', boundaryId: 'd' })).toEqual({
      summary: 'S',
      messages: [],
    })
  })
})
