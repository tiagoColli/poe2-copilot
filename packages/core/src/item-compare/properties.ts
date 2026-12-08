import type { ItemProperty, ParsedItem } from '../item-text/types.ts'
import { modKey } from './key.ts'
import { finite, round2 } from './round.ts'
import type { DamageRange, PropertyPair, PropertyValue } from './types.ts'

const ELEMENT_TAGS = new Set(['fire', 'cold', 'lightning'])
const ELEMENT_DAMAGE_NAMES = new Set([
  'Elemental Damage',
  'Fire Damage',
  'Cold Damage',
  'Lightning Damage',
])

const AUGMENTED = / \(augmented\)/g
const NUMBER = /\d+(?:,\d{3})*(?:\.\d+)?/g
const PLURAL_AFTER_NUMBER = /# (\w+?)s\b/g

function textKey(text: string): string {
  return modKey(
    text
      .replace(AUGMENTED, '')
      .replace(NUMBER, '#')
      .replace(PLURAL_AFTER_NUMBER, '# $1'),
  )
}

function damageRange(min: number, max: number): DamageRange {
  return { min, max, average: round2((min + max) / 2) }
}

function isRange(value: PropertyValue['value']): value is DamageRange {
  return typeof value === 'object' && value !== null
}

function isElementDamage(property: ItemProperty): boolean {
  return (
    property.name !== undefined &&
    ELEMENT_DAMAGE_NAMES.has(property.name) &&
    property.parts.length > 0 &&
    property.parts.every(
      part => part.tag !== undefined && ELEMENT_TAGS.has(part.tag),
    )
  )
}

function rowsOf(property: ItemProperty): PropertyValue[] {
  const name = property.name ?? null
  if (isElementDamage(property)) {
    return property.parts.map(part => ({
      key: part.tag ?? '',
      name,
      texts: [property.text],
      value: damageRange(finite(part.min), finite(part.max)),
    }))
  }
  const [only, ...rest] = property.parts
  const isDamage = property.name?.endsWith(' Damage') === true
  let value: PropertyValue['value'] = null
  if (only !== undefined && rest.length === 0) {
    value = isDamage
      ? damageRange(finite(only.min), finite(only.max))
      : finite(only.min)
  }
  return [
    {
      key: property.name ?? textKey(property.text),
      name,
      texts: [property.text],
      value,
    },
  ]
}

function sumValues(
  a: PropertyValue['value'],
  b: PropertyValue['value'],
): PropertyValue['value'] {
  if (typeof a === 'number' && typeof b === 'number') return round2(a + b)
  if (isRange(a) && isRange(b)) {
    return damageRange(round2(a.min + b.min), round2(a.max + b.max))
  }
  return null
}

export function itemPropertyValues(item: ParsedItem): PropertyValue[] {
  const rows = new Map<string, PropertyValue>()
  for (const row of item.properties.flatMap(rowsOf)) {
    const existing = rows.get(row.key)
    rows.set(
      row.key,
      existing === undefined
        ? row
        : {
            ...existing,
            texts: [...existing.texts, ...row.texts],
            value: sumValues(existing.value, row.value),
          },
    )
  }
  return [...rows.values()]
}

function differenceOf(
  first: PropertyValue['value'],
  second: PropertyValue['value'],
): PropertyPair['difference'] {
  if (typeof first === 'number' && typeof second === 'number') {
    return round2(second - first)
  }
  if (isRange(first) && isRange(second)) {
    return {
      min: round2(second.min - first.min),
      max: round2(second.max - first.max),
      average: round2(second.average - first.average),
    }
  }
  return null
}

export function pairProperties(
  first: readonly PropertyValue[],
  second: readonly PropertyValue[],
): {
  readonly both: readonly PropertyPair[]
  readonly onlyFirst: readonly PropertyValue[]
  readonly onlySecond: readonly PropertyValue[]
} {
  const secondByKey = new Map(second.map(row => [row.key, row]))
  const firstKeys = new Set(first.map(row => row.key))
  const both: PropertyPair[] = []
  const onlyFirst: PropertyValue[] = []
  for (const row of first) {
    const other = secondByKey.get(row.key)
    if (other === undefined) {
      onlyFirst.push(row)
      continue
    }
    both.push({
      key: row.key,
      first: row,
      second: other,
      difference: differenceOf(row.value, other.value),
    })
  }
  return {
    both,
    onlyFirst,
    onlySecond: second.filter(row => !firstKeys.has(row.key)),
  }
}
