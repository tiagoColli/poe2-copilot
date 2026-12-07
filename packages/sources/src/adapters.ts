import { gggtracker } from './gggtracker.ts'
import { poeNinja } from './poe-ninja.ts'

/**
 * Every source the server can reach. Adding an adapter is one file and one
 * entry in this list.
 */
export const adapters = [poeNinja, gggtracker] as const

export type SourceName = (typeof adapters)[number]['name']
