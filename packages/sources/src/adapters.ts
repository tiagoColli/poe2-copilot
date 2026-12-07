import { gggtracker } from './gggtracker.ts'
import { poeNinja } from './poe-ninja.ts'
import { repoe } from './repoe.ts'

/**
 * Every source the server can reach. Adding an adapter is one file and one
 * entry in this list.
 */
export const adapters = [poeNinja, gggtracker, repoe] as const

export type SourceName = (typeof adapters)[number]['name']
