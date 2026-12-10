import { describe, expect, test } from 'vitest'
import { listFixtures } from '../item-text/test-fixtures.ts'
import { findItemBlocks } from './blocks.ts'

const BOOTS = [
  'Item Class: Boots',
  'Rarity: Rare',
  'Bramble March',
  'Sekhema Sandals',
  '--------',
  'Item Level: 82',
  '--------',
  '+30% to Fire Resistance',
  '+20 to Dexterity',
].join('\n')

const fractured =
  listFixtures().find(f => f.name === 'ee2/fractured-item.advanced')?.text ?? ''

function withoutLastSection(text: string): string {
  const lines = text.split('\n')
  const last = lines.lastIndexOf('--------')
  return lines.slice(0, last).join('\n')
}

describe('findItemBlocks', () => {
  test('E1 finds one item with words around it', () => {
    const text = `what is this?\n\n${BOOTS}\n\nhow much?`
    const blocks = findItemBlocks(text)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.raw).toBe(BOOTS)
    expect(text.slice(blocks[0]?.start, blocks[0]?.end)).toBe(BOOTS)
  })

  test('E2 words glued after the last section stay in the item', () => {
    const blocks = findItemBlocks(`${BOOTS}\nhow much?`)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.raw).toBe(`${BOOTS}\nhow much?`)
  })

  test('E4 two items back to back', () => {
    const blocks = findItemBlocks(`${BOOTS}\n${BOOTS}`)
    expect(blocks.map(b => b.raw)).toEqual([BOOTS, BOOTS])
  })

  test('E5 item, words, item', () => {
    const blocks = findItemBlocks(`${BOOTS}\n\nand this one:\n\n${BOOTS}`)
    expect(blocks).toHaveLength(2)
  })

  test('E21 three items with a blank line between each', () => {
    expect(findItemBlocks([BOOTS, BOOTS, BOOTS].join('\n\n'))).toHaveLength(3)
  })

  test('a block with no separator ends at its first blank line', () => {
    const blocks = findItemBlocks('Item Class: Boots\nhello\n\nthanks')
    expect(blocks.map(b => b.raw)).toEqual(['Item Class: Boots\nhello'])
  })

  test('E8 CRLF is kept in raw', () => {
    const text = BOOTS.replace(/\n/g, '\r\n')
    const [block] = findItemBlocks(`hi\r\n\r\n${text}\r\n\r\nbye`)
    expect(block?.raw).toBe(text)
  })

  test('E9 an indented paste keeps its indentation', () => {
    const text = BOOTS.split('\n')
      .map(line => `    ${line}`)
      .join('\n')
    const [block] = findItemBlocks(text)
    expect(block?.raw).toBe(text)
  })

  test('E10 an anchor in the middle of a line is plain text', () => {
    expect(findItemBlocks('look: Item Class: Boots')).toEqual([])
  })

  test('E11 an older copy starting at Rarity', () => {
    const text = 'Rarity: Rare\nName\nBase\n--------\nItem Level: 5'
    expect(findItemBlocks(text).map(b => b.raw)).toEqual([text])
  })

  test('a Rarity line right under Item Class is one block, not two', () => {
    expect(findItemBlocks(BOOTS)).toHaveLength(1)
  })

  test('E13 separators in prose without an anchor are not an item', () => {
    expect(findItemBlocks('a\n--------\nb')).toEqual([])
  })

  test('E16 empty and blank text have no blocks', () => {
    expect(findItemBlocks('')).toEqual([])
    expect(findItemBlocks('   \n ')).toEqual([])
  })

  test('E19 an advanced copy with mod blocks last keeps every block', () => {
    const text = withoutLastSection(fractured)
    const [block] = findItemBlocks(`hi\n\n${text}\n\nthanks`)
    expect(block?.raw).toBe(text.trimEnd())
  })

  test('E20 every fixture minus its last section keeps all its lines', () => {
    for (const fixture of listFixtures()) {
      const { text } = fixture
      if (!text.includes('--------') || !/Item Class:|^Rarity:/m.test(text))
        continue
      const cut = withoutLastSection(text).trimEnd()
      const blocks = findItemBlocks(`words\n\n${cut}\n\nmore words`)
      expect(blocks, fixture.name).toHaveLength(1)
      expect(blocks[0]?.raw, fixture.name).toBe(cut)
    }
  })
})
