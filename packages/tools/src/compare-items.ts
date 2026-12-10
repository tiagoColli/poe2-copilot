import { compareItems, parseItemText, type ItemComparison } from '@poe2/core'
import { compareItemsOutput } from '@poe2/shapes'
import { z } from 'zod'
import { defineTool, ToolError } from './define.ts'

const MAX_TEXT = 10_000

const input = z.object({
  first: z.string().min(1).max(MAX_TEXT),
  second: z.string().min(1).max(MAX_TEXT),
})

export type CompareItemsInput = z.output<typeof input>

function parse(text: string, which: 'first' | 'second') {
  const result = parseItemText(text)
  if (result.ok) return result.item
  throw new ToolError(
    result.error.code === 'not-an-item'
      ? `The ${which} text is not an item`
      : `The ${which} text could not be read`,
  )
}

export function compareItemTexts({
  first,
  second,
}: CompareItemsInput): ItemComparison {
  const firstItem = parse(first, 'first')
  const secondItem = parse(second, 'second')
  return compareItems(firstItem, secondItem)
}

export const compareItemsTool = defineTool({
  name: 'compare_items',
  description:
    'Compares two items given as the text the game copies (Ctrl+C or Ctrl+Alt+C). Mods are paired by their text with the numbers as #, summed when one item has the same line from several sources; every difference is second − first. Each item also gets totals: weapon DPS, elemental and chaos resistance, life, mana and energy shield. It does not say whether an item is an upgrade for a character and it does not price items: run a price check on each.',
  input,
  output: compareItemsOutput,
  handler: args => compareItemTexts(args),
})
