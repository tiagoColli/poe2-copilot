import { expect, test } from 'vitest'
import {
  divExRates,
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
