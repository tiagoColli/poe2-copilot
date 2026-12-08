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

type Hour = { next_change_id: unknown; markets: RawMarket[] }

const PER_SIDE = [
  'volume_traded',
  'lowest_stock',
  'highest_stock',
  'lowest_ratio',
  'highest_ratio',
] as const

function renamed(market: RawMarket, copy: number, pad: string): RawMarket {
  if (copy === 0 && pad === '') return market
  const rename = (item: string) => `${item}#${String(copy)}${pad}`
  const pair: [string, string] = [
    rename(market.market_pair[0]),
    rename(market.market_pair[1]),
  ]
  const result: RawMarket = {
    ...market,
    market_id: pair.join('|'),
    market_pair: pair,
  }
  for (const field of PER_SIDE) {
    result[field] = Object.fromEntries(
      Object.entries(market[field]).map(([item, value]) => [
        rename(item),
        value,
      ]),
    )
  }
  return result
}

function built(hour: Hour, markets: number, pad: string): Buffer {
  const result: RawMarket[] = []
  for (let copy = 0; result.length < markets; copy += 1) {
    for (const market of hour.markets.slice(0, markets - result.length)) {
      result.push(renamed(market, copy, pad))
    }
  }
  return Buffer.from(JSON.stringify({ ...hour, markets: result }))
}

const ITEM_NAMES_PER_MARKET = 14

/**
 * A full-size hour built from a recorded or inline hour body: its markets
 * repeated in order up to `markets`, every copy after the first with `#n`
 * on both items so every pair stays distinct. Item names are padded until
 * the body holds at least `minBytes`, whatever the seed's item lengths.
 */
export function fullSizeHour(
  seed: Buffer,
  markets = 1900,
  minBytes = 1_500_000,
): Buffer {
  const hour = JSON.parse(seed.toString('utf8')) as Hour
  if (hour.markets.length === 0) throw new Error('the seed hour has no market')
  const plain = built(hour, markets, '')
  if (plain.byteLength >= minBytes) return plain
  const short = minBytes - plain.byteLength
  for (
    let pad = Math.ceil(short / (markets * ITEM_NAMES_PER_MARKET));
    ;
    pad += 1
  ) {
    const body = built(hour, markets, '~'.repeat(pad))
    if (body.byteLength >= minBytes) return body
  }
}
