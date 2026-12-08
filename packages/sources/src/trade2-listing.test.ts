import { describe, expect, test } from 'vitest'
import { trade2, type Trade2FetchResult } from './trade2.ts'
import { toListing } from './trade2-listing.ts'

type Raw = Record<string, unknown>

function parse(
  listing: Raw = {},
  item: Raw = {},
  account: Raw = {},
): Trade2FetchResult {
  const body = trade2.endpoints.fetch.response.parse({
    result: [
      {
        id: 'abc123',
        listing: {
          method: 'psapi',
          indexed: '2026-12-12T10:00:00Z',
          account: { name: 'A#1', online: null, ...account },
          ...listing,
        },
        item,
      },
    ],
  })
  const [first] = body.result
  if (first === null || first === undefined) throw new Error('no result')
  return first
}

const mod = (description: string, domain = 'explicit', hash?: string) => ({
  description,
  domain,
  ...(hash === undefined ? {} : { hash }),
})

describe('toListing', () => {
  test('M1–M3: price keeps amount and currency, drops type, null when absent', () => {
    expect(
      toListing(
        parse({ price: { type: '~price', amount: 1, currency: 'exalted' } }),
      ).price,
    ).toEqual({ amount: 1, currency: 'exalted' })
    expect(
      toListing(parse({ price: { amount: 0.5, currency: 'divine' } })).price,
    ).toEqual({ amount: 0.5, currency: 'divine' })
    expect(toListing(parse()).price).toBeNull()
    expect(toListing(parse({ price: null })).price).toBeNull()
  })

  test.each([
    ['M4 null', null, 'offline'],
    ['M5 false', false, 'offline'],
    ['M6 a league', { league: 'X' }, 'online'],
    ['M7 afk', { status: 'afk' }, 'afk'],
    ['M8 dnd', { status: 'dnd' }, 'online'],
    ['M8 empty', {}, 'online'],
  ])('%s maps to %s', (_name, online, status) => {
    const listing = toListing(parse({}, {}, { online }))
    expect(listing.seller).toEqual({ account: 'A#1', status })
  })

  test('M9, M10: indexedAt is the instant, method as is', () => {
    const listing = toListing(parse({ method: 'merchant' }))
    expect(listing.indexedAt.getTime()).toBe(Date.parse('2026-12-12T10:00:00Z'))
    expect(listing.method).toBe('merchant')
    expect(toListing(parse()).id).toBe('abc123')
  })

  test.each([
    ['M11 12', { fee: 12 }, 12],
    ['M11 0', { fee: 0 }, 0],
  ])('%s keeps the fee', (_name, over, fee) => {
    expect(toListing(parse(over)).fee).toBe(fee)
  })

  test.each([
    ['M12 absent', {}],
    ['M12 string', { fee: 'x' }],
    ['M12 null', { fee: null }],
  ])('%s has no fee key', (_name, over) => {
    expect(toListing(parse(over))).not.toHaveProperty('fee')
  })

  test('M13: mods come in the item’s key order, each array in its order', () => {
    const listing = toListing(
      parse(
        {},
        {
          implicitMods: [mod('i1', 'implicit')],
          explicitMods: [mod('e1'), mod('e2')],
        },
      ),
    )
    expect(listing.mods.map(m => m.text)).toEqual(['i1', 'e1', 'e2'])
  })

  test('M14: three arrays map in key order', () => {
    const three = (domain: string) => [
      mod('a', domain),
      mod('b', domain),
      mod('c', domain),
    ]
    const listing = toListing(
      parse(
        {},
        {
          runeMods: three('rune'),
          enchantMods: three('enchant'),
          explicitMods: three('explicit'),
        },
      ),
    )
    expect(listing.mods).toHaveLength(9)
    expect(listing.mods.map(m => m.source)).toEqual([
      ...Array<string>(3).fill('rune'),
      ...Array<string>(3).fill('enchant'),
      ...Array<string>(3).fill('explicit'),
    ])
  })

  test.each(['desecrated', 'fractured', 'crafted', 'enchant', 'rune'])(
    'M15: domain %s is the source',
    domain => {
      const [first] = toListing(
        parse({}, { explicitMods: [mod('x', domain)] }),
      ).mods
      expect(first?.source).toBe(domain)
    },
  )

  test('M16: an unknown domain is other, the domain kept', () => {
    const [first] = toListing(
      parse({}, { explicitMods: [mod('x', 'scourge')] }),
    ).mods
    expect(first).toMatchObject({ source: 'other', domain: 'scourge' })
  })

  test.each([
    ['M17', 'stat.explicit.stat_3299347043', 'explicit.stat_3299347043'],
    ['M19', 'explicit.stat_1', 'explicit.stat_1'],
  ])('%s: the hash loses a leading stat. only', (_name, hash, statId) => {
    const [first] = toListing(
      parse({}, { explicitMods: [mod('x', 'explicit', hash)] }),
    ).mods
    expect(first?.statId).toBe(statId)
  })

  test('M18: no hash is a null statId, the mod kept', () => {
    const [first] = toListing(
      parse({}, { desecratedMods: [mod('x', 'desecrated')] }),
    ).mods
    expect(first).toMatchObject({ statId: null, text: 'x' })
  })

  test.each([
    ['M20', '+120 to all [Attributes|Attributes]', '+120 to all Attributes'],
    ['M21a', '[StunThreshold|Stun Threshold]', 'Stun Threshold'],
    ['M21b', '[Life]', 'Life'],
    [
      'M21c',
      '+28% to all [ElementalDamage|Elemental] [Resistances]',
      '+28% to all Elemental Resistances',
    ],
    ['M22', '[Life] a\n[Mana|Mana pool] b', 'Life a\nMana pool b'],
  ])('%s: tags in %j resolve', (_name, description, text) => {
    const [first] = toListing(
      parse({}, { explicitMods: [mod(description)] }),
    ).mods
    expect(first?.text).toBe(text)
  })

  test('M23: pseudoMods are not mapped', () => {
    const listing = toListing(
      parse({}, { pseudoMods: [{ text: 'x' }], explicitMods: [mod('e')] }),
    )
    expect(listing.mods.map(m => m.text)).toEqual(['e'])
  })

  test('M24: an item with no mods arrays has no mods', () => {
    expect(toListing(parse()).mods).toEqual([])
  })
})
