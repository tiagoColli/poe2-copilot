export type TierInput = {
  modId: string
  generationType: string
  group: string
  requiredLevel: number
}

export type Tiered<T extends TierInput> = T & {
  tier: number | null
  tierCount: number | null
  tied: boolean
}

const tieredTypes = new Set(['prefix', 'suffix'])
const typeOrder = ['prefix', 'suffix', 'corrupted']

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function typeRank(generationType: string): number {
  const rank = typeOrder.indexOf(generationType)
  return rank === -1 ? typeOrder.length : rank
}

function rankGroup<T extends TierInput>(entries: T[]): Tiered<T>[] {
  if (!tieredTypes.has(entries[0]?.generationType ?? '')) {
    return entries.map(entry => ({
      ...entry,
      tier: null,
      tierCount: null,
      tied: false,
    }))
  }
  const levels = [...new Set(entries.map(entry => entry.requiredLevel))].sort(
    (a, b) => a - b,
  )
  const perLevel = new Map<number, number>()
  for (const entry of entries) {
    perLevel.set(
      entry.requiredLevel,
      (perLevel.get(entry.requiredLevel) ?? 0) + 1,
    )
  }
  return entries.map(entry => ({
    ...entry,
    tier: levels.indexOf(entry.requiredLevel) + 1,
    tierCount: levels.length,
    tied: (perLevel.get(entry.requiredLevel) ?? 0) > 1,
  }))
}

export function rankTiers<T extends TierInput>(
  entries: readonly T[],
): Tiered<T>[] {
  const groups = new Map<string, T[]>()
  for (const entry of entries) {
    const key = JSON.stringify([entry.generationType, entry.group])
    const group = groups.get(key)
    if (group === undefined) groups.set(key, [entry])
    else group.push(entry)
  }
  return [...groups.values()]
    .flatMap(group => rankGroup(group))
    .sort(
      (a, b) =>
        typeRank(a.generationType) - typeRank(b.generationType) ||
        compareText(a.generationType, b.generationType) ||
        compareText(a.group, b.group) ||
        (a.tier ?? 0) - (b.tier ?? 0) ||
        compareText(a.modId, b.modId),
    )
}
