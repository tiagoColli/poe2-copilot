import { describe, expect, test } from 'vitest'
import { fallbackTitle, sanitizeTitle, TITLE_MAX_CHARS } from './title.ts'

describe('sanitizeTitle', () => {
  test.each([
    ['"Boss tips"', 'Boss tips'],
    ['# Boss tips\nsecond line', 'Boss tips'],
    ['', ''],
    ['   \n  ', ''],
    ['<b>x</b>', 'bx/b'],
    ['“Quoted”', 'Quoted'],
  ])('%j gives %j', (raw, want) => {
    expect(sanitizeTitle(raw)).toBe(want)
  })

  test('cuts 100 characters to 80', () => {
    expect(sanitizeTitle('a'.repeat(100))).toHaveLength(TITLE_MAX_CHARS)
  })
})

describe('fallbackTitle', () => {
  test('is the first 60 characters of the question on one line', () => {
    const text = `where do I farm\n${'x'.repeat(100)}`
    const title = fallbackTitle(text)
    expect(title).toHaveLength(60)
    expect(title.startsWith('where do I farm x')).toBe(true)
  })

  test('is empty for a blank question', () => {
    expect(fallbackTitle('   ')).toBe('')
  })
})
