import type { ExchangeOverview, Poe2scoutItem } from '@poe2/sources'

export type LinkedItem = {
  tradeId: string
  /** The GGG path poe2scout gives the id; `null` when it gives none or the link conflicts. */
  path: string | null
  sources: { 'poe-ninja': boolean; poe2scout: boolean; ggg: boolean }
}

export type ItemLinks = {
  items: Map<string, LinkedItem>
  unmatched: {
    /** poe.ninja ids poe2scout does not list. */
    ninja: string[]
    /** poe2scout apiIds poe.ninja does not list. */
    scout: string[]
    /** GGG paths no poe2scout item claims (a conflicting path counts as unclaimed). */
    ggg: string[]
    /** poe2scout apiIds that come with no GGG path. */
    path: string[]
  }
  /** A path two apiIds claim, or an apiId with two paths: linked to nothing. */
  conflicts: {
    paths: { path: string; ids: string[] }[]
    ids: { id: string; paths: string[] }[]
  }
  /** poe2scout items with no `apiId` (uniques), left out of `items`. */
  skippedWithoutId: number
}

const sorted = (values: Iterable<string>): string[] =>
  [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

function group(pairs: readonly [string, string][]): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>()
  for (const [key, value] of pairs) {
    result.set(key, (result.get(key) ?? new Set()).add(value))
  }
  return result
}

/**
 * Links items across sources by trade id: poe.ninja's `id` is poe2scout's
 * `apiId`, and poe2scout's `baseItemTypeId` is the GGG path. No table: the
 * path comes from the poe2scout input.
 */
export function linkItems(input: {
  ninja: readonly ExchangeOverview[]
  scout: readonly Poe2scoutItem[]
  gggPaths: Iterable<string>
}): ItemLinks {
  const ninjaIds = new Set(
    input.ninja.flatMap(overview => overview.lines.map(line => line.id)),
  )
  const gggPaths = new Set(input.gggPaths)
  const identified = input.scout.filter(
    (item): item is Poe2scoutItem & { apiId: string } => item.apiId !== null,
  )
  const scoutIds = new Set(identified.map(item => item.apiId))
  const withPath = identified.flatMap(({ apiId, baseItemTypeId }) =>
    baseItemTypeId === null
      ? []
      : [[apiId, baseItemTypeId] as [string, string]],
  )
  const unpathed = identified.flatMap(({ apiId, baseItemTypeId }) =>
    baseItemTypeId === null ? [apiId] : [],
  )
  const pathsById = group(withPath)
  const idsByPath = group(withPath.map(([id, path]) => [path, id]))

  const conflictPaths = sorted(
    [...idsByPath].filter(([, ids]) => ids.size > 1).map(([path]) => path),
  )
  const conflictIds = sorted(
    [...pathsById].filter(([, paths]) => paths.size > 1).map(([id]) => id),
  )
  const blockedPaths = new Set(conflictPaths)
  const blockedIds = new Set(conflictIds)

  const pathOf = (id: string): string | null => {
    const paths = pathsById.get(id)
    if (paths === undefined || blockedIds.has(id)) return null
    const [path] = paths
    return path === undefined || blockedPaths.has(path) ? null : path
  }

  const items = new Map<string, LinkedItem>()
  for (const tradeId of sorted(new Set([...ninjaIds, ...scoutIds]))) {
    const path = pathOf(tradeId)
    items.set(tradeId, {
      tradeId,
      path,
      sources: {
        'poe-ninja': ninjaIds.has(tradeId),
        poe2scout: scoutIds.has(tradeId),
        ggg: path !== null && gggPaths.has(path),
      },
    })
  }
  const claimed = new Set(
    [...items.values()].flatMap(item =>
      item.path === null ? [] : [item.path],
    ),
  )

  return {
    items,
    unmatched: {
      ninja: sorted([...ninjaIds].filter(id => !scoutIds.has(id))),
      scout: sorted([...scoutIds].filter(id => !ninjaIds.has(id))),
      ggg: sorted([...gggPaths].filter(path => !claimed.has(path))),
      path: sorted(new Set(unpathed.filter(id => !pathsById.has(id)))),
    },
    conflicts: {
      paths: conflictPaths.map(path => ({
        path,
        ids: sorted(idsByPath.get(path) ?? []),
      })),
      ids: conflictIds.map(id => ({
        id,
        paths: sorted(pathsById.get(id) ?? []),
      })),
    },
    skippedWithoutId: input.scout.length - identified.length,
  }
}
