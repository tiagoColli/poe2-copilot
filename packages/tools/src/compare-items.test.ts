import { compareItems, parseItemText } from '@poe2/core'
import { listFixtures } from '@poe2/core/item-text-testing'
import { describe, expect, test } from 'vitest'
import { compareItemTexts } from './compare-items.ts'
import { ToolError } from './define.ts'
import { registry } from './index.ts'
import { testToolContext } from './test-context.ts'

const fixture = (name: string) => {
  const found = listFixtures().find(candidate => candidate.name === name)
  if (found === undefined) throw new Error(`unknown fixture: ${name}`)
  return found.text
}

const BODY = fixture('0.5.5/rare-body-armour.advanced')
const BODY_ENHANCED = fixture(
  '0.5.5/rare-body-armour-corruption-enhancement.advanced',
)

const item = (text: string) => {
  const result = parseItemText(text)
  if (!result.ok) throw new Error('did not parse')
  return result.item
}

describe('compare_items', () => {
  test('compare_items compares two item texts through the registry without a database', async () => {
    const ctx = testToolContext()
    expect(ctx.db).toBeUndefined()
    expect(
      await registry.call(
        'compare_items',
        { first: BODY, second: BODY_ENHANCED },
        ctx,
      ),
    ).toEqual({
      kind: 'ok',
      value: compareItems(item(BODY), item(BODY_ENHANCED)),
    })
  })

  test('a text that is not an item fails with which one, never the text', async () => {
    const ctx = testToolContext()
    const call = (first: string, second: string) =>
      registry.call('compare_items', { first, second }, ctx)
    await expect(call('hello', BODY)).rejects.toThrow(
      'The first text is not an item',
    )
    await expect(call(BODY, 'secret words')).rejects.toThrow(
      'The second text is not an item',
    )
    await expect(call('hello', 'secret words')).rejects.toThrow(
      'The first text is not an item',
    )
    const error = await call(BODY, 'secret words').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ToolError)
    expect((error as Error).message).not.toContain('secret')
  })

  test.each([[''], ['x'.repeat(10_001)]])(
    'compare_items refuses an empty text and one over 10,000 characters (%#)',
    async text => {
      for (const args of [
        { first: text, second: BODY },
        { first: BODY, second: text },
      ]) {
        const result = await registry.call(
          'compare_items',
          args,
          testToolContext(),
        )
        expect(result.kind).toBe('invalid_input')
      }
    },
  )

  test('a text of exactly 10,000 characters is accepted', async () => {
    const padded = `${BODY.trimEnd()}\n${'\n'.repeat(10_000)}`.slice(0, 10_000)
    expect(padded).toHaveLength(10_000)
    const result = await registry.call(
      'compare_items',
      { first: padded, second: BODY },
      testToolContext(),
    )
    expect(result.kind).toBe('ok')
  })

  test('compare_items is registered with two required string inputs', () => {
    const tool = registry.get('compare_items')
    expect(tool?.jsonSchema).toMatchObject({
      type: 'object',
      required: ['first', 'second'],
      properties: {
        first: { type: 'string', minLength: 1, maxLength: 10_000 },
        second: { type: 'string', minLength: 1, maxLength: 10_000 },
      },
    })
  })

  test('compareItemTexts is pure: no database, nothing fetched', () => {
    expect(compareItemTexts({ first: BODY, second: BODY }).sameClass).toBe(true)
  })
})
