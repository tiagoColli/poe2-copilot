import { describe, expect, test } from 'vitest'
import type { CurrencyRates, Listing } from '../trade/index.ts'
import { toExalted } from './convert.ts'

const R: CurrencyRates = { divine: 100, chaos: 0.25 }

function priced(amount: number, currency: string): Listing {
  return {
    id: 'x',
    price: { amount, currency },
    seller: { account: 'A#1', status: 'online' },
    indexedAt: new Date('2026-12-07T11:00:00Z'),
    method: 'psapi',
    mods: [],
  }
}

describe('CV1–CV14: a price converts to exalted, or is excluded as no-price or unknown-currency', () => {
  test.each([
    ['CV1', priced(40, 'exalted'), R, 40],
    ['CV2', priced(0.5, 'divine'), R, 50],
    ['CV3', priced(200, 'chaos'), R, 50],
    ['CV10', priced(40, 'exalted'), { divine: 100 }, 40],
    ['CV11', priced(40, 'exalted'), { exalted: 0, divine: 100 }, 40],
  ])('%s gives a value', (_id, listing, rates, value) => {
    expect(toExalted(listing, rates)).toEqual({ value })
  })

  test('the value is not rounded', () => {
    expect(toExalted(priced(0.57, 'divine'), R)).toEqual({
      value: 0.57 * 100,
    })
  })

  test.each([
    ['CV4 null', { ...priced(1, 'exalted'), price: null }],
    ['CV5 zero', priced(0, 'exalted')],
    ['CV6 negative', priced(-5, 'exalted')],
    ['CV7 NaN', priced(Number.NaN, 'exalted')],
    ['CV7 Infinity', priced(Number.POSITIVE_INFINITY, 'exalted')],
    ['CV13 overflow', priced(1e308, 'divine')],
    ['CV14 underflow', priced(5e-324, 'chaos')],
  ])('%s is no-price', (_id, listing) => {
    expect(toExalted(listing, R)).toEqual({ excluded: 'no-price' })
  })

  test.each([
    ['CV8', priced(1, 'mirror'), R],
    ['CV9 zero', priced(1, 'divine'), { divine: 0 }],
    ['CV9 negative', priced(1, 'divine'), { divine: -1 }],
    ['CV9 NaN', priced(1, 'divine'), { divine: Number.NaN }],
    ['CV9 Infinity', priced(1, 'divine'), { divine: Number.POSITIVE_INFINITY }],
    ['CV12 toString', priced(1, 'toString'), R],
    ['CV12 __proto__', priced(1, '__proto__'), R],
    [
      'CV12 inherited rate',
      priced(1, 'chaos'),
      Object.create({ chaos: 2 }) as CurrencyRates,
    ],
  ])('%s is unknown-currency', (_id, listing, rates) => {
    expect(toExalted(listing, rates)).toEqual({ excluded: 'unknown-currency' })
  })
})
