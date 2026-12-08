import { describe, expect, test } from 'vitest'
import { DIVINE_PATH, EXALTED_PATH } from '../rates.ts'
import { PIN_LEAGUE, UNLISTED_PATH, WHOLE_MARKET_PATHS } from './keep.ts'
import {
  trimFragments,
  trimHour,
  trimScoutItems,
  trimUniques,
} from './trims.ts'

const body = (value: unknown) => Buffer.from(JSON.stringify(value))
const parse = (buffer: Buffer): unknown => JSON.parse(buffer.toString('utf8'))

describe('trimFragments', () => {
  test('keeps the lines of the keep-list and the items they name, and the core', () => {
    const page = {
      core: { rates: { exalted: 1 } },
      lines: [{ id: 'ravens-reflection' }, { id: 'other' }],
      items: [{ id: 'ravens-reflection' }, { id: 'other' }],
    }
    expect(parse(trimFragments(body(page)))).toEqual({
      core: page.core,
      lines: [{ id: 'ravens-reflection' }],
      items: [{ id: 'ravens-reflection' }],
    })
  })

  test('throws on a body that is not an overview', () => {
    expect(() => trimFragments(body({ core: {} }))).toThrow('no lines array')
    expect(() => trimFragments(Buffer.from('nope'))).toThrow('not valid JSON')
  })
})

describe('trimUniques', () => {
  test('keeps the first 3 lines and the one with the fewest listings', () => {
    const lines = [5, 6, 7, 8, 1, 9].map((listingCount, id) => ({
      id,
      listingCount,
    }))
    const kept = parse(trimUniques(body({ core: {}, lines }))) as {
      lines: { id: number }[]
    }
    expect(kept.lines.map(line => line.id)).toEqual([0, 1, 2, 4])
  })

  test('keeps a lowest line that is already among the first 3 once', () => {
    const lines = [
      { listingCount: 1 },
      { listingCount: 4 },
      { listingCount: 5 },
    ]
    const kept = parse(trimUniques(body({ lines }))) as { lines: unknown[] }
    expect(kept.lines).toHaveLength(3)
  })
})

describe('trimScoutItems', () => {
  const item = (
    ApiId: string | null,
    BaseItemTypeId: string | null,
  ): Record<string, unknown> => ({ ApiId, BaseItemTypeId })

  test('keeps an item by its apiId or by its path, and the first unpathed and unidentified ones', () => {
    const items = [
      item('divine', 'Metadata/NotPinned'),
      item('not-pinned', EXALTED_PATH),
      item('not-pinned', 'Metadata/X'),
      item('bare-1', null),
      item(null, null),
    ]
    expect(parse(trimScoutItems(body(items)))).toEqual([
      items[0],
      items[1],
      items[3],
      items[4],
    ])
  })

  test('keeps at most 3 unpathed and 2 unidentified items beyond the keep-lists', () => {
    const unpathed = [1, 2, 3, 4].map(at => item(`bare-${String(at)}`, null))
    const unidentified = [1, 2, 3].map(() => item(null, null))
    const kept = parse(
      trimScoutItems(body([...unpathed, ...unidentified])),
    ) as unknown[]
    expect(kept).toHaveLength(5)
  })

  test('throws on a body that is not a list', () => {
    expect(() => trimScoutItems(body({}))).toThrow('not an array')
  })
})

describe('trimHour', () => {
  const market = (league: string, first: string, second: string) => ({
    league,
    market_pair: [first, second],
  })
  const wholePath = WHOLE_MARKET_PATHS[1] ?? UNLISTED_PATH

  test('keeps the pin league div/ex market, the listed-against-unit markets and the whole-market paths, in either pair order', () => {
    const markets = [
      market(PIN_LEAGUE, DIVINE_PATH, EXALTED_PATH),
      market(
        PIN_LEAGUE,
        'Metadata/Items/Currency/CurrencyRerollRare',
        DIVINE_PATH,
      ),
      market(
        PIN_LEAGUE,
        EXALTED_PATH,
        'Metadata/Items/Currency/CurrencyUpgradeToRare',
      ),
      market(
        PIN_LEAGUE,
        wholePath,
        'Metadata/Items/Currency/CurrencyRerollRare',
      ),
      market(PIN_LEAGUE, 'Metadata/Y', wholePath),
      market(
        PIN_LEAGUE,
        'Metadata/Items/Currency/CurrencyRerollRare',
        'Metadata/Y',
      ),
      market(PIN_LEAGUE, 'Metadata/Y', 'Metadata/Z'),
      market('Standard', DIVINE_PATH, EXALTED_PATH),
    ]
    const kept = parse(trimHour(body({ next_change_id: 5, markets }))) as {
      next_change_id: number
      markets: unknown[]
    }
    expect(kept.next_change_id).toBe(5)
    expect(kept.markets).toEqual(markets.slice(0, 5))
  })
})
