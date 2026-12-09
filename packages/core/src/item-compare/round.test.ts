import { expect, test } from 'vitest'
import { round2 } from './round.ts'

test('round2 keeps two decimals and never returns -0', () => {
  expect(round2(0.1 + 0.2)).toBe(0.3)
  expect(round2(1.2 - 0.3)).toBe(0.9)
  expect(Object.is(round2(-0.001), 0)).toBe(true)
})

test('round2 reads a number that is not finite as 0 and keeps a finite one too large to scale', () => {
  expect(round2(Number.POSITIVE_INFINITY)).toBe(0)
  expect(round2(Number.NEGATIVE_INFINITY)).toBe(0)
  expect(round2(Number.NaN)).toBe(0)
  expect(round2(1e307)).toBe(1e307)
})
