export const DIVINE = 'Metadata/Items/Currency/CurrencyModValues'
export const EXALTED = 'Metadata/Items/Currency/CurrencyAddModToRare'

/** Hour 2026-12-04T16:00Z, the probed divine/exalted market. */
export const PROBED_HOUR = 1796400000

export type RawMarket = {
  league: string
  market_id: string
  market_pair: [string, string]
  volume_traded: Record<string, number>
  lowest_stock: Record<string, number>
  highest_stock: Record<string, number>
  lowest_ratio: Record<string, number>
  highest_ratio: Record<string, number>
  [key: string]: unknown
}

export function rawMarket(
  league = 'Standard',
  pair: [string, string] = [DIVINE, EXALTED],
): RawMarket {
  const [first, second] = pair
  return {
    league,
    market_id: pair.join('|'),
    market_pair: pair,
    volume_traded: { [first]: 204, [second]: 78739 },
    lowest_stock: { [first]: 3, [second]: 1200 },
    highest_stock: { [first]: 95, [second]: 41000 },
    lowest_ratio: { [first]: 1, [second]: 460 },
    highest_ratio: { [first]: 1, [second]: 351 },
  }
}

export function rawHour(
  markets: readonly unknown[],
  nextChangeId = PROBED_HOUR + 3600,
): { next_change_id: number; markets: unknown[] } {
  return { next_change_id: nextChangeId, markets: [...markets] }
}

export function hourBody(
  markets: readonly unknown[],
  nextChangeId?: number,
): string {
  return JSON.stringify(rawHour(markets, nextChangeId))
}
