import { expect, expectTypeOf, test } from 'vitest'
import type { Listing, ListingPrice, ListingSearch } from '../index.ts'

test('the listing types are exported from @poe2/core', () => {
  const priced: Listing = {
    id: 'a',
    price: { amount: 0.5, currency: 'divine' },
    seller: { account: 'Name#1', status: 'online' },
    indexedAt: new Date('2026-12-07T11:00:00Z'),
    method: 'psapi',
  }
  const unpriced: Listing = { ...priced, id: 'b', price: null }
  const search: ListingSearch = {
    total: 2,
    instantBuyout: true,
    listings: [priced, unpriced],
  }
  expect(search.listings).toHaveLength(2)
  expectTypeOf<Listing['price']>().toEqualTypeOf<ListingPrice | null>()
})
