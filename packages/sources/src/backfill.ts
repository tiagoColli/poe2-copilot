import { poe2scoutBackfill } from './poe2scout-backfill.ts'
import { poeNinjaBackfill } from './poe-ninja-backfill.ts'

export {
  EXCHANGE_TYPES,
  poeNinjaBackfill,
  UNIQUE_TYPES,
  type ExchangeType,
  type UniqueType,
} from './poe-ninja-backfill.ts'
export {
  DAILY_HISTORY_DAYS,
  DAY_PATTERN,
  poe2scoutBackfill,
} from './poe2scout-backfill.ts'

/** The adapters of the one-off history backfill. Never part of `adapters`. */
export const backfillAdapters = [poeNinjaBackfill, poe2scoutBackfill] as const

export type BackfillSourceName = (typeof backfillAdapters)[number]['name']
