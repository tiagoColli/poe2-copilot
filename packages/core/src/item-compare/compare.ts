import type { ParsedItem } from '../item-text/types.ts'
import { pairMods, totalMods } from './mods.ts'
import { itemPropertyValues, pairProperties } from './properties.ts'
import { itemTotals } from './totals.ts'
import type {
  ItemComparison,
  ItemSide,
  ModTotal,
  PropertyValue,
} from './types.ts'

function sideOf(
  item: ParsedItem,
  unrevealed: ItemSide['unrevealed'],
): ItemSide {
  return {
    name: item.name ?? null,
    baseType: item.baseType.resolved ? item.baseType.name : null,
    itemClass: item.itemClass ?? null,
    rarity: item.rarity,
    totals: itemTotals(item),
    unrevealed,
    unparsedLineCount: item.unparsedLines.length,
  }
}

export function compareItems(
  first: ParsedItem,
  second: ParsedItem,
): ItemComparison {
  const firstMods = totalMods(first)
  const secondMods = totalMods(second)
  const firstClass = first.itemClass
  const secondClass = second.itemClass
  const mods: readonly [readonly ModTotal[], readonly ModTotal[]] = [
    firstMods.totals,
    secondMods.totals,
  ]
  const properties: readonly [PropertyValue[], PropertyValue[]] = [
    itemPropertyValues(first),
    itemPropertyValues(second),
  ]
  return {
    first: sideOf(first, firstMods.unrevealed),
    second: sideOf(second, secondMods.unrevealed),
    sameClass:
      firstClass === undefined || secondClass === undefined
        ? null
        : firstClass === secondClass,
    mods: pairMods(...mods),
    properties: pairProperties(...properties),
  }
}
