import { parseItemText, type ParsedItem } from '@poe2/core'

/** The only row of a `returning()` that must have produced one. */
export function first<T>(rows: readonly T[]): T {
  const [row] = rows
  if (row === undefined) throw new Error('expected one row')
  return row
}

const SAMPLE_ITEM = [
  'Item Class: Rings',
  'Rarity: Rare',
  'Doom Loop',
  'Sapphire Ring',
  '--------',
  'Item Level: 80',
  '--------',
  '+30% to Cold Resistance',
].join('\n')

/** A parsed item for tests that need a stored one. */
export function sampleItem(): { originalText: string; parsed: ParsedItem } {
  const result = parseItemText(SAMPLE_ITEM)
  if (!result.ok) throw new Error('the sample item did not parse')
  return { originalText: SAMPLE_ITEM, parsed: result.item }
}
