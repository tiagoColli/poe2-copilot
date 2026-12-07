import { describe, expect, test } from 'vitest'
import { normalizeLines } from './normalize.ts'
import { splitSections } from './sections.ts'

function sectionTexts(text: string): string[][] {
  return splitSections(normalizeLines(text)).sections.map(section =>
    section.lines.map(line => line.text),
  )
}

describe('normalizeLines and splitSections', () => {
  test('N1: CRLF line endings split into the same sections', () => {
    expect(sectionTexts('a\r\nb\r\n--------\r\nc')).toEqual([['a', 'b'], ['c']])
  })

  test('N2: trailing spaces and tabs are trimmed, leading spaces kept', () => {
    expect(normalizeLines('a \t\n  b  \n\tc\t')).toEqual(['a', '  b', '\tc'])
  })

  test('N3: trailing empty lines are dropped', () => {
    expect(normalizeLines('a\nb\n\n\n')).toEqual(['a', 'b'])
  })

  test('N4: a blank line inside a section is skipped and reported', () => {
    const split = splitSections(normalizeLines('a\n\nb\n--------\nc'))
    expect(split.sections.map(s => s.lines.map(l => l.text))).toEqual([
      ['a', 'b'],
      ['c'],
    ])
    expect(split.blanks).toEqual([1])
    expect(split.separators).toEqual([3])
  })

  test('N5: nine dashes or an indented separator is a line, not a separator', () => {
    expect(sectionTexts('a\n---------\n --------\nb')).toEqual([
      ['a', '---------', ' --------', 'b'],
    ])
  })

  test('N6: two separators in a row give an empty section', () => {
    expect(sectionTexts('a\n--------\n--------\nb')).toEqual([['a'], [], ['b']])
  })

  test('N7: lone CR line endings are line breaks', () => {
    expect(sectionTexts('a\rb\r--------\rc')).toEqual([['a', 'b'], ['c']])
  })

  test('N8: a long run of spaces inside a line is trimmed in linear time', () => {
    const line = `x${' '.repeat(100_000)}y`
    const started = performance.now()
    expect(normalizeLines(`${line} \t`)).toEqual([line])
    expect(performance.now() - started).toBeLessThan(500)
  })

  test('N9: a leading byte order mark is dropped', () => {
    expect(normalizeLines('\uFEFFa\nb')).toEqual(['a', 'b'])
  })

  test('N10: indentation common to every line is removed, blank lines aside', () => {
    expect(normalizeLines('  a\n    b\n\n  c')).toEqual(['a', '  b', '', 'c'])
  })

  test('line numbers point at the normalized lines', () => {
    const split = splitSections(normalizeLines('a\n--------\nb'))
    expect(split.sections[1]?.lines).toEqual([{ line: 2, text: 'b' }])
  })
})
