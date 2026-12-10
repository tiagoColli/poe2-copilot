import { describe, expect, test } from 'vitest'
import {
  blankMemoryInBlock,
  DEFAULT_MEMORY_MAX_ENTRIES,
  MEMORY_TEXT_MAX_CHARS,
  memoryTextSchema,
  normalizeMemoryText,
} from './memory.ts'

describe('normalizeMemoryText', () => {
  test('trims and collapses whitespace and newlines into single spaces', () => {
    expect(normalizeMemoryText('  prefers   melee\n builds ')).toBe(
      'prefers melee builds',
    )
  })
})

describe('memoryTextSchema', () => {
  const ok = (text: string) => memoryTextSchema.safeParse(text).success

  test('keeps the limits as named constants', () => {
    expect(MEMORY_TEXT_MAX_CHARS).toBe(200)
    expect(DEFAULT_MEMORY_MAX_ENTRIES).toBe(20)
  })

  test('normalises the text it returns', () => {
    expect(memoryTextSchema.parse('  a \n b ')).toBe('a b')
  })

  test('rejects empty text and text of only spaces', () => {
    expect(ok('')).toBe(false)
    expect(ok('   \n ')).toBe(false)
  })

  test('accepts 200 characters and rejects 201', () => {
    expect(ok('a'.repeat(200))).toBe(true)
    expect(ok('a'.repeat(201))).toBe(false)
  })

  test('rejects a link, a control character and an invisible character', () => {
    expect(ok('see https://x.test/a')).toBe(false)
    expect(ok('see www.x.test')).toBe(false)
    expect(ok('[a](b)')).toBe(false)
    expect(ok('zero​width')).toBe(false)
    expect(ok('tag\u{e0041}char')).toBe(false)
    expect(ok('bell\u0007')).toBe(false)
    expect(ok('variation️selector')).toBe(false)
  })

  test('accepts a note that mentions currency but no price guard applies', () => {
    expect(ok('plays Standard, trades in divines')).toBe(true)
  })

  test('accepts a link without a scheme: the guard is a decision, not a gap', () => {
    expect(ok('see x.test/a')).toBe(true)
  })

  test('keeps the case: two spellings are two texts', () => {
    expect(memoryTextSchema.parse('Prefers melee')).not.toBe(
      memoryTextSchema.parse('prefers melee'),
    )
  })
})

describe('blankMemoryInBlock', () => {
  const block = [
    'Memories:',
    '- plays melee',
    '- plays melee builds',
    '- plays solo (league: Dawn)',
    'Noted after your last chat:',
    '- added: "plays melee"',
    '- changed: "plays melee" to "plays ranged"',
    '- removed: "plays melee builds"',
    'Last conversation (2026-12-08):',
    'They said "plays melee" in passing.',
  ].join('\n')

  test('blanks the memory line and the noted quoted forms and leaves other lines', () => {
    expect(blankMemoryInBlock(block, 'plays melee')).toBe(
      [
        'Memories:',
        '- [deleted]',
        '- plays melee builds',
        '- plays solo (league: Dawn)',
        'Noted after your last chat:',
        '- added: "[deleted]"',
        '- changed: "[deleted]" to "plays ranged"',
        '- removed: "plays melee builds"',
        'Last conversation (2026-12-08):',
        'They said "plays melee" in passing.',
      ].join('\n'),
    )
  })

  test('blanks a memory line that carries a league tag and keeps the tag', () => {
    expect(blankMemoryInBlock(block, 'plays solo')).toContain(
      '- [deleted] (league: Dawn)',
    )
  })

  test('leaves a block that does not mention the text as it was', () => {
    expect(blankMemoryInBlock(block, 'something else')).toBe(block)
  })
})
