export const TREE_NODE_KINDS = [
  'keystone',
  'jewel_socket',
  'mastery',
  'notable',
  'ascendancy_start',
  'attribute',
  'normal',
] as const

export type TreeNodeKind = (typeof TREE_NODE_KINDS)[number]

const flagName = /^is[A-Z]/

const kindByFlag: readonly [string, TreeNodeKind][] = [
  ['isKeystone', 'keystone'],
  ['isJewelSocket', 'jewel_socket'],
  ['isMastery', 'mastery'],
  ['isNotable', 'notable'],
  ['isAscendancyStart', 'ascendancy_start'],
  ['isGenericAttribute', 'attribute'],
]

export function nodeFlags(record: Readonly<Record<string, unknown>>): string[] {
  return Object.entries(record)
    .filter(([key, value]) => flagName.test(key) && value === true)
    .map(([key]) => key)
    .toSorted()
}

export function nodeKind(flags: readonly string[]): TreeNodeKind {
  const found = kindByFlag.find(([flag]) => flags.includes(flag))
  return found?.[1] ?? 'normal'
}
