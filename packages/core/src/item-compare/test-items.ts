import { listFixtures } from '../item-text/test-fixtures.ts'
import { parseItemText } from '../item-text/parse.ts'
import type { ItemMod, ItemProperty, ParsedItem } from '../item-text/types.ts'

const fixtures = listFixtures()

export function fixtureItem(name: string): ParsedItem {
  const fixture = fixtures.find(candidate => candidate.name === name)
  if (fixture === undefined) throw new Error(`unknown fixture: ${name}`)
  const result = parseItemText(fixture.text)
  if (!result.ok) throw new Error(`fixture ${name} did not parse`)
  return result.item
}

export function explicitMod(
  text: string,
  template: string,
  values: readonly number[],
  type?: 'prefix' | 'suffix',
): ItemMod {
  const modValues = values.map(value => ({ value }))
  return {
    source: 'explicit',
    ...(type === undefined ? {} : { type }),
    text,
    template,
    values: modValues,
    lines: [{ text, template, values: modValues }],
    reminderText: [],
  }
}

export function unrevealedMod(type: 'prefix' | 'suffix'): ItemMod {
  return { ...explicitMod('', '', [], type), lines: [], unrevealed: true }
}

export function withMods(mods: readonly ItemMod[]): ParsedItem {
  return { ...fixtureItem('0.5.5/rare-ring-crafted.advanced'), mods }
}

export function withProperties(
  properties: readonly ItemProperty[],
): ParsedItem {
  return { ...fixtureItem('0.5.5/rare-ring-crafted.advanced'), properties }
}
