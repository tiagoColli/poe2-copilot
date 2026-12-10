import type { ParsedItem } from '../item-text/index.ts'

const FIELD_MAX = 80
const HEADER_MAX = 400
const MOD_LINE_MAX = 120
const MOD_LINES_MAX = 20
const MARKER_MAX = 2500

/** Control, format and line-break characters make a field a place to hide text. */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu

function clean(value: string, max: number): string {
  return value.replace(UNSAFE, '').trim().slice(0, max)
}

function capitalise(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1)
}

const FLAGS: [keyof ParsedItem['flags'], string][] = [
  ['corrupted', 'corrupted'],
  ['unidentified', 'unidentified'],
  ['mirrored', 'mirrored'],
  ['sanctified', 'sanctified'],
  ['fractured', 'fractured'],
  ['unmodifiable', 'unmodifiable'],
  ['cannotUse', 'cannot be used'],
]

/** One line about the item: rarity, class, quoted name, base type, level, mod count, flags. */
export function summariseItem(item: ParsedItem): string {
  const lead = [capitalise(item.rarity), item.itemClass]
    .filter((part): part is string => part !== undefined && part !== '')
    .map(part => clean(part, FIELD_MAX))
    .join(' ')
  const name =
    item.name === undefined
      ? ''
      : ` ${JSON.stringify(clean(item.name, FIELD_MAX))}`
  const parts = [`${lead}${name}`]
  if (item.baseType.resolved) parts.push(clean(item.baseType.name, FIELD_MAX))
  if (item.itemLevel !== undefined) {
    parts.push(`item level ${String(item.itemLevel)}`)
  }
  const mods = item.mods.length
  parts.push(`${String(mods)} ${mods === 1 ? 'modifier' : 'modifiers'}`)
  for (const [key, label] of FLAGS)
    if (item.flags[key] === true) parts.push(label)
  const unread = item.unparsedLines.length
  if (unread > 0) {
    parts.push(
      `${String(unread)} ${unread === 1 ? 'line' : 'lines'} not understood`,
    )
  }
  return parts.join(', ').slice(0, HEADER_MAX)
}

/** The modifier lines as pasted, one entry per line, cut and capped. */
export function modLinesOf(item: ParsedItem): string[] {
  const lines = item.mods
    .flatMap(mod => mod.lines.map(line => clean(line.text, MOD_LINE_MAX)))
    .filter(line => line !== '')
  if (lines.length <= MOD_LINES_MAX) return lines
  return [
    ...lines.slice(0, MOD_LINES_MAX),
    `and ${String(lines.length - MOD_LINES_MAX)} more`,
  ]
}

/** What the model is told of an item: the header and the bounded modifier lines. */
export function markerOf(item: ParsedItem): string {
  const header = summariseItem(item)
  const lines = modLinesOf(item)
  const build = (shown: readonly string[]): string =>
    shown.length === 0
      ? header
      : `${header}. Modifiers as pasted: ${shown.join('; ')}`
  // the id and the fixed words around the summary take about 130 characters
  let shown = lines
  while (shown.length > 0 && build(shown).length > MARKER_MAX - 130) {
    shown = shown.slice(0, -1)
  }
  return build(shown)
}
