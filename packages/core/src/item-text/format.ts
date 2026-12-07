import type { ItemMod, ItemTextFormat } from './types.ts'

export function detectFormat(
  hasHeaderLine: boolean,
  mods: readonly ItemMod[],
): ItemTextFormat {
  const hasRange = mods.some(mod =>
    mod.values.some(value => value.range !== undefined),
  )
  if (hasHeaderLine || hasRange) return 'advanced'
  const sameInBoth = mods.every(
    mod => mod.source === 'rune' || mod.source === 'enchant',
  )
  return sameInBoth ? 'either' : 'plain'
}
