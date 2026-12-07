import { NUMBER, toNumber } from './numbers.ts'

export type FlagName =
  | 'corrupted'
  | 'unidentified'
  | 'mirrored'
  | 'sanctified'
  | 'fractured'
  | 'unmodifiable'
  | 'twiceCorrupted'

const FLAG_LINES: ReadonlyMap<string, FlagName> = new Map([
  ['Corrupted', 'corrupted'],
  ['Unidentified', 'unidentified'],
  ['Mirrored', 'mirrored'],
  ['Sanctified', 'sanctified'],
  ['Fractured Item', 'fractured'],
  ['Unmodifiable', 'unmodifiable'],
  ['Twice Corrupted', 'twiceCorrupted'],
])

// Example: `Unidentified (Tier 4)`
const UNIDENTIFIED_TIER = /^Unidentified \(Tier (\d+)\)$/
// Example: `Item Level: 80`
const ITEM_LEVEL = /^Item Level: (\d+)$/
// Example: `Sockets: S S`
const SOCKETS = /^Sockets: (\S.*)$/
// Example: `Stack Size: 1,448/40`
const STACK_SIZE = new RegExp(String.raw`^Stack Size: (${NUMBER})/(${NUMBER})$`)
// Example: `Note: ~b/o 1 aug`
const NOTE = /^Note: (.*)$/
// Example: `Grants Skill: Level 18 Cackling Companions`
const GRANTS_SKILL = /^Grants Skill: (\S.*)$/

export interface FlagLine {
  readonly flag: FlagName
  readonly tier?: number
}

export function readFlag(text: string): FlagLine | undefined {
  const flag = FLAG_LINES.get(text)
  if (flag !== undefined) return { flag }
  const tier = UNIDENTIFIED_TIER.exec(text)?.[1]
  return tier === undefined
    ? undefined
    : { flag: 'unidentified', tier: Number(tier) }
}

export function isFlagSection(lines: readonly string[]): boolean {
  return lines.length > 0 && lines.every(line => readFlag(line) !== undefined)
}

export function readItemLevel(text: string): number | undefined {
  const level = ITEM_LEVEL.exec(text)?.[1]
  return level === undefined ? undefined : Number(level)
}

export function readSockets(text: string): string[] | undefined {
  return SOCKETS.exec(text)?.[1]
    ?.split(' ')
    .filter(socket => socket !== '')
}

export function readStack(
  text: string,
): { readonly size: number; readonly max: number } | undefined {
  const match = STACK_SIZE.exec(text)
  const size = match?.[1]
  const max = match?.[2]
  return size === undefined || max === undefined
    ? undefined
    : { size: toNumber(size), max: toNumber(max) }
}

export function readNote(text: string): string | undefined {
  return NOTE.exec(text)?.[1]
}

export function readGrantedSkill(text: string): string | undefined {
  return GRANTS_SKILL.exec(text)?.[1]
}
