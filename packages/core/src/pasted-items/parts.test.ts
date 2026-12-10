import {
  modelTextOfPart,
  pastedItemDataSchema,
  unreadItemDataSchema,
} from '@poe2/shapes'
import { describe, expect, test } from 'vitest'
import { listFixtures } from '../item-text/test-fixtures.ts'
import { findPastedItems } from './find.ts'
import { toMessageParts } from './parts.ts'

const BOOTS = (
  listFixtures().find(f => f.name === 'ee2/fractured-item.advanced')?.text ?? ''
).trimEnd()
const ID = '0190a1b2-0000-7000-8000-000000000001'

function partsOf(text: string) {
  const found = findPastedItems(text, { maxItemChars: 8000, maxItems: 5 })
  if (!found.ok) throw new Error(found.error.code)
  return toMessageParts(found.segments, [ID, ID])
}

describe('toMessageParts', () => {
  test('P1 an item becomes a pasted-item part with its text and summary', () => {
    const parts = partsOf(`look:\n\n${BOOTS}\n\nthanks`)
    expect(parts.map(p => p.type)).toEqual(['text', 'data-pasted-item', 'text'])
    const part = parts[1]
    expect(
      pastedItemDataSchema.safeParse(part && 'data' in part ? part.data : 0)
        .success,
    ).toBe(true)
    expect(part).toMatchObject({ data: { id: ID, text: BOOTS } })
  })

  test('P2 an unreadable item is a text part then an unread part', () => {
    const parts = partsOf('Item Class: Boots\nhello')
    expect(parts).toEqual([
      { type: 'text', text: 'Item Class: Boots\nhello' },
      {
        type: 'data-unread-item',
        data: { reason: expect.any(String) as string },
      },
    ])
    expect(
      unreadItemDataSchema.safeParse((parts[1] as { data: unknown }).data)
        .success,
    ).toBe(true)
  })

  test('the text and item parts in order spell the original message', () => {
    const text = `a\n\n${BOOTS}\n\nb`
    const parts = partsOf(text)
    const joined = parts
      .map(p =>
        p.type === 'text'
          ? p.text
          : p.type === 'data-pasted-item'
            ? p.data.text
            : '',
      )
      .join('')
    expect(joined).toBe(text)
  })
})

describe('modelTextOfPart', () => {
  test('P3 the marker holds the id and the summary and not the raw text', () => {
    const parts = partsOf(BOOTS)
    const text = modelTextOfPart(parts[0] as never)
    expect(text).toContain(ID)
    expect(text).toContain('Miracle Siege')
    expect(text).not.toContain('Item Class:')
    expect(text).not.toContain('Physical Damage: 381')
  })

  test('P4 another data part gives undefined', () => {
    expect(
      modelTextOfPart({ type: 'data-turn-error', data: {} }),
    ).toBeUndefined()
  })

  test('P5 malformed data gives undefined', () => {
    expect(
      modelTextOfPart({ type: 'data-pasted-item', data: { id: 'x' } }),
    ).toBeUndefined()
    expect(modelTextOfPart({ type: 'data-pasted-item' })).toBeUndefined()
  })

  test('an unread part gives a note the model can read', () => {
    const parts = partsOf('Item Class: Boots\nhello')
    expect(modelTextOfPart(parts[1] as never)).toMatch(/could not be read/)
  })
})
