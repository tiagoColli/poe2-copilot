import type { HeaderSourcePrefix, ModHeader, ModHeaderKind } from './types.ts'

const OPEN = '{ '
const CLOSE = ' }'
const TAG_SEPARATOR = ' — '

// The words are the game client's own strings (Sidekick data/poe2/en/texts.json).
// Examples: `Fractured Crafted Suffix Modifier "of Archaeology" (Tier: 1, Lvl: 45)`, `Implicit Modifier (Lvl: 60)`
const HEADER_KIND =
  /^((?:(?:Desecrated|Fractured|Crafted) )*)(Prefix|Suffix|Implicit|Unique|Vaal Unique) Modifier(?: "([^"]+)")?(?: \(Tier: (\d+)(?:, Lvl: (\d+))?\))?(?: \(Lvl: (\d+)\))?(?: \(Rank: (\d+)(?:, Lvl: (\d+))?\))?$/

// Example: `Corruption Enhancement`
const ENCHANT_HEADER = /^(?:Corruption )?Enhancement$/

/** When source words stack, the first of these that is present is the source. */
const SOURCE_WORDS: readonly (readonly [string, HeaderSourcePrefix])[] = [
  ['Fractured ', 'fractured'],
  ['Desecrated ', 'desecrated'],
  ['Crafted ', 'crafted'],
]

const KINDS: ReadonlyMap<string, ModHeaderKind> = new Map([
  ['Prefix', 'prefix'],
  ['Suffix', 'suffix'],
  ['Implicit', 'implicit'],
  ['Unique', 'unique'],
  ['Vaal Unique', 'unique'],
])

function sourcePrefixOf(words: string): HeaderSourcePrefix | undefined {
  return SOURCE_WORDS.find(([word]) => words.includes(word))?.[1]
}

// Example: `{ Implicit Modifier }`
export function isHeaderLine(text: string): boolean {
  return (
    text.length >= OPEN.length + CLOSE.length + 1 &&
    text.startsWith(OPEN) &&
    text.endsWith(CLOSE)
  )
}

// Example: `{ Prefix Modifier "Shocking" (Tier: 4) — Damage, Elemental, Lightning, Attack }`
export function readModHeader(text: string): ModHeader | undefined {
  if (!isHeaderLine(text)) {
    return undefined
  }
  const inner = text.slice(OPEN.length, -CLOSE.length)
  const split = inner.indexOf(TAG_SEPARATOR)
  const left = split === -1 ? inner : inner.slice(0, split)
  const [right = '', ...notes] =
    split === -1
      ? []
      : inner.slice(split + TAG_SEPARATOR.length).split(TAG_SEPARATOR)
  const tags = right === '' ? [] : right.split(', ').filter(tag => tag !== '')
  const note = notes.length === 0 ? {} : { note: notes.join(TAG_SEPARATOR) }
  if (ENCHANT_HEADER.test(left)) {
    return { text, kind: 'enchant', tags, ...note }
  }
  const match = HEADER_KIND.exec(left)
  const kind = KINDS.get(match?.[2] ?? '')
  if (match === null || kind === undefined) {
    return undefined
  }
  const [, words = '', , name, tier, tierLevel, onlyLevel, rank, rankLevel] =
    match
  const sourcePrefix = sourcePrefixOf(words)
  const level = tierLevel ?? onlyLevel ?? rankLevel
  return {
    text,
    kind,
    ...(sourcePrefix === undefined ? {} : { sourcePrefix }),
    ...(name === undefined ? {} : { name }),
    ...(tier === undefined ? {} : { tier: Number(tier) }),
    ...(rank === undefined ? {} : { rank: Number(rank) }),
    ...(level === undefined ? {} : { level: Number(level) }),
    tags,
    ...note,
  }
}
