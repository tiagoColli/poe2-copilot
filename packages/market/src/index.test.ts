import { expect, test } from 'vitest'
import {
  confidenceOf,
  divExRates,
  gggPrices,
  linkItems,
  ninjaExchangePrices,
  ninjaUniquePrices,
  MARKET_THRESHOLDS,
  resolveLeague,
  UnknownLeagueError,
} from './index.ts'

test('resolveLeague, divExRates and the thresholds are exported from @poe2/market', () => {
  const league = resolveLeague({
    ninja: [{ id: 'Standard', name: 'Standard' }],
  })
  const result = divExRates({ league })
  expect(result.reference).toBeNull()
  expect(result.bySource.ggg).toEqual({ missing: 'not-fetched' })
  expect(MARKET_THRESHOLDS.disagreement).toBe(0.25)
  expect(() => resolveLeague({ ninja: [] })).toThrow(UnknownLeagueError)
})

test('confidenceOf and the price functions are exported from @poe2/market', () => {
  const fetchedAt = new Date('2026-12-08T12:00:00Z')
  expect(confidenceOf('listings', 1)).toBe('low')
  expect(
    ninjaExchangePrices(
      { data: { core: null, lines: [] }, fetchedAt },
      'Currency',
    ),
  ).toEqual({ missing: 'no-rates' })
  expect(
    ninjaUniquePrices(
      { data: { core: null, lines: [] }, fetchedAt },
      'UniqueWeapons',
    ),
  ).toEqual({ missing: 'no-rates' })
  expect(
    gggPrices(undefined, 'Standard', { value: 300, source: 'ggg', fetchedAt }),
  ).toEqual({ missing: 'not-fetched' })
})

test('linkItems is exported from @poe2/market', () => {
  const links = linkItems({ ninja: [], scout: [], gggPaths: ['Metadata/X'] })
  expect(links.unmatched.ggg).toEqual(['Metadata/X'])
})
