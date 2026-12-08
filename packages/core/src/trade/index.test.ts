import { expect, expectTypeOf, test } from 'vitest'
import type {
  Listing,
  ListingMod,
  ListingPrice,
  ListingSearch,
  ModSource,
} from '../index.ts'

test('the listing types are exported from @poe2/core', () => {
  const priced: Listing = {
    id: 'a',
    price: { amount: 0.5, currency: 'divine' },
    seller: { account: 'Name#1', status: 'online' },
    indexedAt: new Date('2026-12-07T11:00:00Z'),
    method: 'psapi',
    mods: [],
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

test('ListingMod is exported and a listing carries its mods', () => {
  const explicit: ListingMod = {
    source: 'explicit',
    domain: 'item',
    statId: 'explicit.stat_1',
    text: '+10 to Life',
  }
  const other: ListingMod = {
    source: 'other',
    domain: 'scourge',
    statId: null,
    text: 'x',
  }
  const listing: Listing = {
    id: 'a',
    price: null,
    seller: { account: 'Name#1', status: 'online' },
    indexedAt: new Date('2026-12-07T11:00:00Z'),
    method: 'psapi',
    mods: [explicit, other],
  }
  expect(listing.mods).toHaveLength(2)
  expectTypeOf<ListingMod['source']>().toEqualTypeOf<ModSource | 'other'>()
})
