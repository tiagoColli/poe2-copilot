import { loadConfig } from '@poe2/core'
import { listFixtures } from '@poe2/core/item-text-testing'
import { describe, expect, test } from 'vitest'
import { MAX_MESSAGE_CHARS } from './conversation-service.ts'
import { modelHistory } from './history.ts'
import { createBuildUserParts, type PastedItemsStore } from './paste-intake.ts'

const fixtures = listFixtures()
const BOOTS = (
  fixtures.find(f => f.name === 'ee2/fractured-item.advanced')?.text ?? ''
).trimEnd()
const NOTED = [
  'Item Class: Rings',
  'Rarity: Rare',
  'Doom Loop',
  'Sapphire Ring',
  '--------',
  'Item Level: 80',
  '--------',
  '+30% to Cold Resistance',
  '--------',
  'Note: ~b/o 1 div SELLERNOTE',
].join('\n')

function setup(limits = { maxItemChars: 8000, maxItems: 5 }) {
  const calls: { conversationId: string; count: number }[] = []
  const rows: { originalText: string }[] = []
  const store: PastedItemsStore = {
    insertMany: (conversationId, items) => {
      calls.push({ conversationId, count: items.length })
      rows.push(...items)
      return Promise.resolve(
        items.map(
          (_, i) => `0190a1b2-0000-7000-8000-00000000000${String(i + 1)}`,
        ),
      )
    },
  }
  return { build: createBuildUserParts({ store, limits }), calls, rows }
}

const C = '0190a1b2-0000-7000-8000-0000000000c1'

describe('createBuildUserParts', () => {
  test('stores a parsed item per found item, with words around it as text', async () => {
    const { build, rows, calls } = setup()
    const result = await build({
      conversationId: C,
      text: `look\n\n${BOOTS}\n\nthanks`,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.parts.map(p => (p as { type: string }).type)).toEqual([
      'text',
      'data-pasted-item',
      'text',
    ])
    expect(rows).toEqual([
      { originalText: BOOTS, parsed: expect.anything() as unknown },
    ])
    expect(calls).toEqual([{ conversationId: C, count: 1 }])
  })

  test('two items are stored in one call', async () => {
    const { build, calls } = setup()
    await build({ conversationId: C, text: `${BOOTS}\n\nand\n\n${BOOTS}` })
    expect(calls).toEqual([{ conversationId: C, count: 2 }])
  })

  test('a broken item stores nothing and returns an unread part', async () => {
    const { build, rows } = setup()
    const result = await build({
      conversationId: C,
      text: 'Item Class: Boots\nhello',
    })
    expect(rows).toEqual([])
    expect(result).toMatchObject({
      ok: true,
      parts: [{ type: 'text' }, { type: 'data-unread-item' }],
    })
  })

  test('plain text is one text part and stores nothing', async () => {
    const { build, calls } = setup()
    expect(await build({ conversationId: C, text: 'hi' })).toEqual({
      ok: true,
      parts: [{ type: 'text', text: 'hi' }],
    })
    expect(calls).toEqual([{ conversationId: C, count: 0 }])
  })

  test.each([
    ['paste-too-long', { maxItemChars: 50, maxItems: 5 }],
    ['too-many-items', { maxItemChars: 8000, maxItems: 1 }],
  ])('refuses with %s and stores nothing', async (code, limits) => {
    const { build, calls } = setup(limits)
    expect(
      await build({ conversationId: C, text: `${BOOTS}\n\n${BOOTS}` }),
    ).toEqual({ ok: false, error: code })
    expect(calls).toEqual([])
  })

  test('the model message holds the id, the header and the mod lines, and never the raw text', async () => {
    const { build } = setup()
    const result = await build({
      conversationId: C,
      text: `is this good?\n\n${NOTED}\n\nthanks`,
    })
    if (!result.ok) throw new Error('refused')
    const model = await modelHistory([
      { role: 'user', parts: result.parts as never },
    ])
    const text = JSON.stringify(model)
    expect(text).toContain('0190a1b2-0000-7000-8000-000000000001')
    expect(text).toContain('Doom Loop')
    expect(text).toContain('+30% to Cold Resistance')
    expect(text).toContain('is this good?')
    expect(text).not.toContain('SELLERNOTE')
    expect(text).not.toContain('Item Class:')
  })
})

describe('the default paste limits fit in one message', () => {
  test('maxItems * maxItemChars plus room for the typed text is at most MAX_MESSAGE_CHARS', () => {
    const config = loadConfig({ HTTP_CONTACT: 'dev@example.com' })
    expect(
      config.CHAT_PASTE_MAX_ITEMS * config.CHAT_PASTE_MAX_ITEM_CHARS + 2000,
    ).toBeLessThanOrEqual(MAX_MESSAGE_CHARS)
  })
})
