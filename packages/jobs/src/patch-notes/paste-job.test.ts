import { describe, expect, test } from 'vitest'
import { patchNotesPaste, type PasteData } from './paste-job.ts'

const data: PasteData = {
  rawHash: 'a'.repeat(64),
  format: 'html',
  threadId: 4016602,
  host: 'www.pathofexile.com',
  title: '0.5.5h Patch Notes',
  date: '2026-11-17T23:23:33.000Z',
  dateOnly: false,
  replace: false,
}

const key = (overrides: Partial<PasteData> = {}) =>
  patchNotesPaste.runKey?.({ ...data, ...overrides })

describe('patch-notes-paste run key', () => {
  test('K1: the same eight fields give the same 64 hex key', () => {
    expect(key()).toMatch(/^[0-9a-f]{64}$/)
    expect(key()).toBe(key({}))
  })

  test.each<[keyof PasteData, PasteData[keyof PasteData]]>([
    ['rawHash', 'b'.repeat(64)],
    ['format', 'markdown'],
    ['threadId', 4016603],
    ['host', 'www.pathofexile2.com'],
    ['date', '2026-11-18T23:23:33.000Z'],
    ['dateOnly', true],
    ['replace', true],
  ])('K1: changing %s alone gives another key', (field, value) => {
    expect(key({ [field]: value })).not.toBe(key())
  })

  test('K2: the same body under another title is another key', () => {
    expect(key({ title: '0.5.5i Patch Notes' })).not.toBe(key())
  })

  test('K3: a title of 500 characters still gives a 64 character key', () => {
    expect(key({ title: 'x'.repeat(500) })).toHaveLength(64)
  })
})
