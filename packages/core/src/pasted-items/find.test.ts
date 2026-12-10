import { describe, expect, test } from 'vitest'
import { parseItemText, type ParsedItem } from '../item-text/index.ts'
import { listFixtures } from '../item-text/test-fixtures.ts'
import { findPastedItems, type PasteSegment } from './find.ts'

const LIMITS = { maxItemChars: 8000, maxItems: 5 }

const fixtures = listFixtures()
const boots = fixtures.find(f => f.name === 'ee2/fractured-item.advanced')
const BOOTS = (boots?.text ?? '').trimEnd()

function segmentsOf(text: string, limits = LIMITS): readonly PasteSegment[] {
  const result = findPastedItems(text, limits)
  if (!result.ok) throw new Error(result.error.code)
  return result.segments
}

function itemOf(segment: PasteSegment | undefined): ParsedItem {
  if (segment?.type !== 'item') throw new Error('not an item segment')
  return segment.item
}

function bare(text: string): ParsedItem {
  const parsed = parseItemText(text)
  if (!parsed.ok) throw new Error('fixture did not parse')
  return parsed.item
}

function spells(text: string, segments: readonly PasteSegment[]): string {
  return segments
    .map(s => (s.type === 'text' ? s.text : s.raw))
    .join('')
    .trimEnd()
    .concat(text.endsWith('\n') ? '' : '') === text.trimEnd()
    ? text
    : 'MISMATCH'
}

describe('findPastedItems', () => {
  test('finds one rare item with words around it and parses it like the bare text', () => {
    const text = `what is this?\n\n${BOOTS}\n\nhow much?`
    const segments = segmentsOf(text)
    expect(segments.map(s => s.type)).toEqual(['text', 'item', 'text'])
    expect(itemOf(segments[1])).toEqual(bare(BOOTS))
    expect(segments[0]).toEqual({ type: 'text', text: 'what is this?\n\n' })
    expect(segments[2]).toEqual({ type: 'text', text: '\n\nhow much?' })
    expect(spells(text, segments)).toBe(text)
  })

  test('two items in one message', () => {
    const segments = segmentsOf(`${BOOTS}\n\nversus\n\n${BOOTS}`)
    expect(segments.map(s => s.type)).toEqual(['item', 'text', 'item'])
  })

  test('three items back to back with a blank line between each', () => {
    const segments = segmentsOf([BOOTS, BOOTS, BOOTS].join('\n\n'))
    expect(segments.filter(s => s.type === 'item')).toHaveLength(3)
  })

  test('the same item twice is two item segments', () => {
    expect(
      segmentsOf(`${BOOTS}\n\n${BOOTS}`).filter(s => s.type === 'item'),
    ).toHaveLength(2)
  })

  test('a broken item is passed through as an unread segment with its reason', () => {
    const segments = segmentsOf('Item Class: Boots\nhello')
    expect(segments).toEqual([
      expect.objectContaining({
        type: 'unread',
        raw: 'Item Class: Boots\nhello',
        reason: expect.any(String) as string,
      }),
    ])
  })

  test('a prose line that starts with Rarity: is unread', () => {
    expect(segmentsOf('Rarity: very rare')[0]?.type).toBe('unread')
  })

  test('empty and blank text have no error', () => {
    expect(segmentsOf('')).toEqual([])
    expect(segmentsOf('  ')).toEqual([{ type: 'text', text: '  ' }])
  })

  test('refuses a block over the size cap', () => {
    const result = findPastedItems(BOOTS, { ...LIMITS, maxItemChars: 100 })
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'paste-too-long' },
    })
  })

  test('refuses more items than the cap, parsed or not', () => {
    const text = `${BOOTS}\n\nItem Class: x\n\n${BOOTS}`
    const result = findPastedItems(text, { ...LIMITS, maxItems: 2 })
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'too-many-items' },
    })
  })

  test('glued words stay in the item and are listed as not understood', () => {
    const segments = segmentsOf(`${BOOTS}\nhow much?`)
    expect(segments).toHaveLength(1)
    expect(itemOf(segments[0]).unparsedLines.map(line => line.text)).toContain(
      'how much?',
    )
  })

  test.each(
    fixtures.filter(f => f.text.includes('Item Class:')).map(f => [f.name, f]),
  )(
    'fixture %s wrapped in words is one item equal to the bare parse',
    (_name, fixture) => {
      const text = fixture.text.trimEnd()
      const segments = segmentsOf(`before\n\n${text}\n\nafter`)
      expect(segments.map(s => s.type)).toEqual(['text', 'item', 'text'])
      expect(itemOf(segments[1])).toEqual(bare(text))
    },
  )

  test.each(
    fixtures
      .filter(
        f => f.text.includes('Item Class:') && f.text.includes('--------'),
      )
      .map(f => [f.name, f]),
  )(
    'fixture %s with words glued on both sides keeps every mod',
    (_name, fixture) => {
      const text = fixture.text.trimEnd()
      const segments = segmentsOf(`words\n${text}\nmore`)
      const item = itemOf(segments.find(s => s.type === 'item'))
      const linesOf = (parsed: ParsedItem) =>
        parsed.mods.flatMap(mod => mod.lines.map(line => line.text))
      expect(linesOf(item)).toEqual(expect.arrayContaining(linesOf(bare(text))))
      // the glued words stay inside the item: unread, or a line of its last section
      const kept = [
        ...item.unparsedLines.map(line => line.text),
        ...linesOf(item),
        ...item.description,
        ...item.flavourText,
        ...(item.note === undefined ? [] : [item.note]),
      ]
      expect(kept.some(line => line.includes('more'))).toBe(true)
    },
  )
})
