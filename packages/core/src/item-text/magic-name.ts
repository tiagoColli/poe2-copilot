import type { BaseType, ModHeader } from './types.ts'

export interface MagicNameInput {
  readonly headers: readonly ModHeader[]
  readonly unidentified: boolean
  readonly baseTypes?: readonly string[]
}

function affixName(
  headers: readonly ModHeader[],
  kind: 'prefix' | 'suffix',
): string | undefined {
  return headers.find(
    header => header.kind === kind && header.name !== undefined,
  )?.name
}

function withoutAffixes(
  line: string,
  prefix: string | undefined,
  suffix: string | undefined,
): string | undefined {
  let rest = line
  if (prefix !== undefined) {
    if (!rest.startsWith(`${prefix} `)) return undefined
    rest = rest.slice(prefix.length + 1)
  }
  if (suffix !== undefined) {
    if (!rest.endsWith(` ${suffix}`)) return undefined
    rest = rest.slice(0, -(suffix.length + 1))
  }
  return rest === '' ? undefined : rest
}

function hasWholeWords(line: string, words: string): boolean {
  let from = line.indexOf(words)
  while (from !== -1) {
    const end = from + words.length
    const startsWord = from === 0 || line[from - 1] === ' '
    const endsWord = end === line.length || line[end] === ' '
    if (startsWord && endsWord) return true
    from = line.indexOf(words, from + 1)
  }
  return false
}

function longestListed(
  line: string,
  baseTypes: readonly string[],
): string | undefined {
  let best: string | undefined
  for (const base of baseTypes) {
    if (
      base !== '' &&
      base.length > (best?.length ?? 0) &&
      hasWholeWords(line, base)
    ) {
      best = base
    }
  }
  return best
}

export function magicBaseType(line: string, input: MagicNameInput): BaseType {
  const prefix = affixName(input.headers, 'prefix')
  const suffix = affixName(input.headers, 'suffix')
  if (prefix !== undefined || suffix !== undefined) {
    const rest = withoutAffixes(line, prefix, suffix)
    if (rest !== undefined) return { resolved: true, name: rest }
  }
  if (input.unidentified) {
    return { resolved: true, name: line }
  }
  const listed =
    input.baseTypes === undefined
      ? undefined
      : longestListed(line, input.baseTypes)
  return listed === undefined
    ? { resolved: false }
    : { resolved: true, name: listed }
}
