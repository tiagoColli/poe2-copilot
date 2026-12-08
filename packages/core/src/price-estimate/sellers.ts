import type { Listing } from '../trade/index.ts'

export interface PricedListing {
  readonly listing: Listing
  /** Price in exalted. */
  readonly value: number
}

export function byValueThenId(a: PricedListing, b: PricedListing): number {
  if (a.value !== b.value) {
    return a.value - b.value
  }
  if (a.listing.id === b.listing.id) {
    return 0
  }
  return a.listing.id < b.listing.id ? -1 : 1
}

/**
 * One listing per seller account: the cheapest in exalted, ties by id. `kept`
 * is sorted by value, then id, whatever the input order.
 */
export function onePerSeller(priced: readonly PricedListing[]): {
  readonly kept: readonly PricedListing[]
  readonly sameSeller: number
} {
  const best = new Map<string, PricedListing>()
  for (const entry of priced) {
    const account = entry.listing.seller.account
    const current = best.get(account)
    if (current === undefined || byValueThenId(entry, current) < 0) {
      best.set(account, entry)
    }
  }
  const kept = [...best.values()].sort(byValueThenId)
  return { kept, sameSeller: priced.length - kept.length }
}
