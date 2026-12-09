import { expect, test } from 'vitest'
import { compareItems, itemTotals, modKey } from '../index.ts'

test('the comparison is exported from the package root', () => {
  expect(typeof compareItems).toBe('function')
  expect(typeof itemTotals).toBe('function')
  expect(modKey('+#% to Cold Resistance')).toBe('#% to Cold Resistance')
})
