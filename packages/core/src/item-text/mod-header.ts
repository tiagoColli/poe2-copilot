import type { HeaderSourcePrefix, ModHeader, ModHeaderKind } from './types.ts'

const OPEN = '{ '
const CLOSE = ' }'
const TAG_SEPARATOR = ' — '

// Example: `Desecrated Suffix Modifier "of Amanamu" (Tier: 1)`
const HEADER_KIND =
  /^(?:(Desecrated|Fractured|Crafted) )?(Prefix|Suffix|Implicit|Unique) Modifier(?: "([^"]+)")?(?: \(Tier: (\d+)\))?(?: \(Rank: (\d+)\))?$/

const SOURCE_PREFIXES: Readonly<Record<string, HeaderSourcePrefix>> = {
  Desecrated: 'desecrated',
  Fractured: 'fractured',
  Crafted: 'crafted',
}

const KINDS: Readonly<Record<string, ModHeaderKind>> = {
  Prefix: 'prefix',
  Suffix: 'suffix',
  Implicit: 'implicit',
  Unique: 'unique',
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
  const right = split === -1 ? '' : inner.slice(split + TAG_SEPARATOR.length)
  const match = HEADER_KIND.exec(left)
  const kind = KINDS[match?.[2] ?? '']
  if (match === null || kind === undefined) {
    return undefined
  }
  const [, prefix, , name, tier, rank] = match
  const sourcePrefix = SOURCE_PREFIXES[prefix ?? '']
  return {
    text,
    kind,
    ...(sourcePrefix === undefined ? {} : { sourcePrefix }),
    ...(name === undefined ? {} : { name }),
    ...(tier === undefined ? {} : { tier: Number(tier) }),
    ...(rank === undefined ? {} : { rank: Number(rank) }),
    tags: right === '' ? [] : right.split(', ').filter(tag => tag !== ''),
  }
}
