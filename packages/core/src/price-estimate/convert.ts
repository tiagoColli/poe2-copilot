import type { CurrencyRates, Listing } from '../trade/index.ts'

export type ExaltedPrice =
  | { readonly value: number }
  | { readonly excluded: 'no-price' | 'unknown-currency' }

const EXALTED = 'exalted'

/**
 * A listing's price in exalted. Exalted is always 1; any other currency needs
 * an own, finite, positive rate. The value is the raw product, never rounded.
 */
export function toExalted(
  listing: Listing,
  rates: CurrencyRates,
): ExaltedPrice {
  const price = listing.price
  if (price === null || !Number.isFinite(price.amount) || price.amount <= 0) {
    return { excluded: 'no-price' }
  }
  let rate = 1
  if (price.currency !== EXALTED) {
    if (!Object.hasOwn(rates, price.currency)) {
      return { excluded: 'unknown-currency' }
    }
    rate = rates[price.currency] ?? Number.NaN
    if (!Number.isFinite(rate) || rate <= 0) {
      return { excluded: 'unknown-currency' }
    }
  }
  const value = price.amount * rate
  return Number.isFinite(value) && value > 0
    ? { value }
    : { excluded: 'no-price' }
}
