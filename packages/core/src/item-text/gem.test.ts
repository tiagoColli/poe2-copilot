import { describe, expect, test } from 'vitest'
import { readGemLine } from './gem.ts'

describe('readGemLine', () => {
  test('a line without a name is the tags line', () => {
    expect(readGemLine('Buff, Persistent, Trigger, Duration, Meta')).toEqual({
      kind: 'tags',
      tags: ['Buff', 'Persistent', 'Trigger', 'Duration', 'Meta'],
    })
  })

  test('Level: N is the gem level', () => {
    expect(readGemLine('Level: 14')).toEqual({ kind: 'level', level: 14 })
    expect(readGemLine('Level: 20 (Max)')).toEqual({ kind: 'level', level: 20 })
  })

  test('any other Name: value line is a property', () => {
    expect(readGemLine('Reservation: 60 Spirit')).toMatchObject({
      kind: 'property',
      property: { name: 'Reservation', value: '60 Spirit' },
    })
  })
})
