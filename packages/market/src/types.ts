/** What a source returned and when it was fetched: `SourceResult<T>` fits as is. */
export type Fetched<T> = { readonly data: T; readonly fetchedAt: Date }

export type RateSource = 'poe-ninja' | 'poe2scout' | 'ggg'

/**
 * A div/ex rate. `fetchedAt` is when the source was fetched, not the market
 * time, and poe.ninja may serve a response up to a day old.
 */
export type RateUsed = {
  readonly value: number
  readonly source: RateSource
  readonly fetchedAt: Date
}
