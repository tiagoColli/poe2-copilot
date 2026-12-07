import type { RequirementKey, Requirements } from './types.ts'

// Example: `Requires: Level 51, 103 (augmented) Dex`
const REQUIRES = /^Requires: (.+)$/
// Example: `Level 90 (unmet)`
const LEVEL = /^Level (\d+)((?: \((?:augmented|unmet)\))*)$/
// Example: `89 (unmet) Str`, `113 Intelligence`
const ATTRIBUTE =
  /^(\d+)((?: \((?:augmented|unmet)\))*) (Str|Dex|Int|Strength|Dexterity|Intelligence)$/

const ATTRIBUTES: Readonly<Record<string, RequirementKey>> = {
  Str: 'strength',
  Strength: 'strength',
  Dex: 'dexterity',
  Dexterity: 'dexterity',
  Int: 'intelligence',
  Intelligence: 'intelligence',
}

export const NO_REQUIREMENTS: Requirements = {
  augmented: [],
  unmet: [],
  other: [],
  lines: [],
}

export interface ReadRequirements {
  readonly requirements: Requirements
  readonly read: readonly number[]
  readonly unread: readonly number[]
}

export function isRequirementLine(text: string): boolean {
  return REQUIRES.test(text)
}

export function readRequirements(lines: readonly string[]): ReadRequirements {
  const values: Partial<Record<RequirementKey, number>> = {}
  const augmented: RequirementKey[] = []
  const unmet: RequirementKey[] = []
  const other: string[] = []
  const read: number[] = []
  const unread: number[] = []
  const kept: string[] = []

  const note = (key: RequirementKey, value: string, marks = ''): void => {
    values[key] = Number(value)
    if (marks.includes('(augmented)')) augmented.push(key)
    if (marks.includes('(unmet)')) unmet.push(key)
  }

  lines.forEach((line, index) => {
    const list = REQUIRES.exec(line)?.[1]
    if (list === undefined) {
      unread.push(index)
      return
    }
    read.push(index)
    kept.push(line)
    for (const entry of list.split(', ')) {
      const level = LEVEL.exec(entry)
      const attribute = ATTRIBUTE.exec(entry)
      const key = ATTRIBUTES[attribute?.[3] ?? '']
      if (level?.[1] !== undefined) {
        note('level', level[1], level[2])
      } else if (attribute?.[1] !== undefined && key !== undefined) {
        note(key, attribute[1], attribute[2])
      } else {
        other.push(entry)
      }
    }
  })

  return {
    requirements: { ...values, augmented, unmet, other, lines: kept },
    read,
    unread,
  }
}
