import { ggg } from './ggg.ts'
import { gggtracker } from './gggtracker.ts'
import { openrouter } from './openrouter.ts'
import { poe2scout } from './poe2scout.ts'
import { poeNinja } from './poe-ninja.ts'
import { repoe } from './repoe.ts'
import { trade2 } from './trade2.ts'
import { trade2Data } from './trade2-data.ts'
import { treeExport, treeTags } from './tree.ts'

/**
 * Every source the server can reach. Adding an adapter is one file and one
 * entry in this list.
 */
export const adapters = [
  poeNinja,
  gggtracker,
  repoe,
  trade2,
  poe2scout,
  trade2Data,
  ggg,
  openrouter,
  treeTags,
  treeExport,
] as const

export type SourceName = (typeof adapters)[number]['name']
