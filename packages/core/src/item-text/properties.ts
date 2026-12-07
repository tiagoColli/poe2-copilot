import { isHeaderLine } from './mod-header.ts'
import { lineSuffix } from './mod-line.ts'
import { NUMBER, toNumber } from './numbers.ts'
import type { ItemProperty, ItemPropertyPart } from './types.ts'

// Example: `Physical Damage: 414-1,043 (augmented)`
const PROPERTY_LINE = /^([^:]{1,40}): (\S.*)$/
const AUGMENTED = ' (augmented)'
// Example: `27-36 (fire)` in `Elemental Damage: 27-36 (fire), 9-13 (cold)`
const PART = new RegExp(
  String.raw`(?<![\d.,])(-?)(${NUMBER})(?:-(${NUMBER}))?%?(?: \(([a-z]+)\))?`,
  'g',
)

export function isPropertyLine(text: string): boolean {
  return PROPERTY_LINE.test(text)
}

export function isPropertySection(
  lines: readonly string[],
  firstAfterNamePlate: boolean,
  beforeItemLevel = false,
): boolean {
  if (lines.length === 0) return false
  if (
    lines.some(line => isHeaderLine(line) || lineSuffix(line) !== undefined)
  ) {
    return false
  }
  if (beforeItemLevel) return true
  return firstAfterNamePlate
    ? lines.some(isPropertyLine)
    : lines.every(isPropertyLine)
}

function partsOf(text: string): ItemPropertyPart[] {
  return [...text.matchAll(PART)].map(match => {
    const [, sign, min = '0', max, tag] = match
    const low = sign === '-' ? -toNumber(min) : toNumber(min)
    return {
      min: low,
      max: max === undefined ? low : toNumber(max),
      ...(tag === undefined ? {} : { tag }),
    }
  })
}

export function readProperty(text: string): ItemProperty {
  const augmented = text.includes(AUGMENTED)
  const match = PROPERTY_LINE.exec(text)
  const name = match?.[1]
  const rawValue = match?.[2]
  if (name === undefined || rawValue === undefined) {
    return {
      text,
      augmented,
      parts: partsOf(text.replaceAll(AUGMENTED, '')),
    }
  }
  const value = rawValue.replaceAll(AUGMENTED, '')
  return { text, name, value, augmented, parts: partsOf(value) }
}
