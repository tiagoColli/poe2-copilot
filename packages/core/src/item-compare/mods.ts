import type { ItemMod, ParsedItem } from '../item-text/types.ts'
import { modKey } from './key.ts'
import { round2 } from './round.ts'
import type { ModPair, ModPart, ModTotal, Unrevealed } from './types.ts'

export function totalMods(item: ParsedItem): {
  readonly totals: readonly ModTotal[]
  readonly unrevealed: Unrevealed
} {
  const groups = new Map<string, ModPart[]>()
  const templates = new Map<string, string[]>()
  let prefixes = 0
  let suffixes = 0
  for (const mod of item.mods) {
    if (mod.unrevealed === true) {
      if (mod.type === 'prefix') prefixes += 1
      if (mod.type === 'suffix') suffixes += 1
      continue
    }
    for (const part of partsOf(mod)) {
      const key = modKey(part.template)
      groups.set(key, [...(groups.get(key) ?? []), part])
      const seen = templates.get(key) ?? []
      if (!seen.includes(part.template))
        templates.set(key, [...seen, part.template])
    }
  }
  const totals = [...groups].map(([key, parts]) => ({
    key,
    templates: templates.get(key) ?? [],
    values: sumValues(parts),
    parts,
  }))
  return { totals, unrevealed: { prefixes, suffixes } }
}

function partsOf(mod: ItemMod): ModPart[] {
  return mod.lines.map(line => ({
    source: mod.source,
    text: line.text,
    template: line.template,
    values: line.values.map(value =>
      Number.isFinite(value.value) ? value.value : 0,
    ),
    gameTier: mod.header?.tier ?? null,
  }))
}

function sumValues(parts: readonly ModPart[]): number[] {
  const width = parts[0]?.values.length ?? 0
  return Array.from({ length: width }, (_, index) =>
    round2(parts.reduce((sum, part) => sum + (part.values[index] ?? 0), 0)),
  )
}

export function pairMods(
  first: readonly ModTotal[],
  second: readonly ModTotal[],
): {
  readonly both: readonly ModPair[]
  readonly onlyFirst: readonly ModTotal[]
  readonly onlySecond: readonly ModTotal[]
} {
  const secondByKey = new Map(second.map(total => [total.key, total]))
  const firstKeys = new Set(first.map(total => total.key))
  const both: ModPair[] = []
  const onlyFirst: ModTotal[] = []
  for (const total of first) {
    const other = secondByKey.get(total.key)
    if (other === undefined) {
      onlyFirst.push(total)
      continue
    }
    both.push({
      key: total.key,
      first: total,
      second: other,
      difference: total.values.map((value, index) =>
        round2((other.values[index] ?? 0) - value),
      ),
    })
  }
  return {
    both,
    onlyFirst,
    onlySecond: second.filter(total => !firstKeys.has(total.key)),
  }
}
