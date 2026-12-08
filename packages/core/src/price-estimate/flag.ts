import { nearestRank } from './percentile.ts'
import type { FlaggedListing } from './types.ts'

export interface FlagEntry {
  readonly id: string
  /** Price in exalted. */
  readonly value: number
}

/**
 * Suspected bait, from the cheapest up: an entry is flagged while it is below
 * `flagRatio` × the median of every entry after it, stopping at the first one
 * that is not, and flagging at most a third of the list.
 */
export function flagBait(
  sorted: readonly FlagEntry[],
  flagRatio: number,
): FlaggedListing[] {
  const cap = Math.floor(sorted.length / 3)
  const flagged: FlaggedListing[] = []
  while (flagged.length < cap) {
    const i = flagged.length
    const entry = sorted[i]
    if (entry === undefined) {
      break
    }
    const above = sorted.slice(i + 1).map(e => e.value)
    if (above.length === 0) {
      break
    }
    const median = nearestRank(above, 0.5)
    if (entry.value >= flagRatio * median) {
      break
    }
    flagged.push({
      id: entry.id,
      priceExalted: entry.value,
      comparedWith: median,
    })
  }
  return flagged
}
