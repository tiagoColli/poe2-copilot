import { describe, expect, test } from 'vitest'
import { mergeListed } from './merge.ts'

const ninjaAt = new Date('2026-12-07T10:00:05Z')
const trade2At = new Date('2026-12-07T10:00:01Z')
const names = [
  'Fate of the Vaal',
  'HC Fate of the Vaal',
  'Forbidden Rites',
  'HC Forbidden Rites',
  'Standard',
  'Hardcore',
]
const ninja = (list: string[]): { name: string }[] =>
  list.map(name => ({ name }))
const trade2 = (list: string[]): { id: string; realm: string }[] =>
  list.map(id => ({ id, realm: 'poe2' }))

describe('mergeListed', () => {
  test('a name in both lists is one league, seenAt is the earlier fetch of the two lists', () => {
    const listed = mergeListed({
      ninja: ninja(names),
      ninjaAt,
      trade2: trade2(names),
      trade2At,
    })
    expect(listed).toHaveLength(6)
    for (const league of listed) {
      expect(league.fromNinja).toBe(true)
      expect(league.seenAt).toEqual(trade2At)
    }
  })

  test("seenAt is poe.ninja's fetch when it is the earlier one", () => {
    const listed = mergeListed({
      ninja: ninja(names),
      ninjaAt: trade2At,
      trade2: trade2(names),
      trade2At: ninjaAt,
    })
    expect(listed.map(league => league.seenAt)).toEqual(
      names.map(() => trade2At),
    )
  })

  test('without trade2, poe.ninja entries are seen at its fetch', () => {
    const listed = mergeListed({
      ninja: ninja(['Standard']),
      ninjaAt,
      trade2: null,
      trade2At,
    })
    expect(listed).toEqual([
      { name: 'Standard', hardcore: false, fromNinja: true, seenAt: ninjaAt },
    ])
  })

  test('a league only trade2 lists is not from poe.ninja', () => {
    const listed = mergeListed({
      ninja: ninja(['Standard']),
      ninjaAt,
      trade2: trade2(['Standard', 'Extra']),
      trade2At,
    })
    expect(listed.find(l => l.name === 'Extra')).toEqual({
      name: 'Extra',
      hardcore: false,
      fromNinja: false,
      seenAt: trade2At,
    })
  })

  test('a league only poe.ninja lists is seen at its fetch', () => {
    const listed = mergeListed({
      ninja: ninja(['Only Ninja']),
      ninjaAt,
      trade2: trade2(['Standard']),
      trade2At,
    })
    expect(listed.find(l => l.name === 'Only Ninja')).toMatchObject({
      fromNinja: true,
      seenAt: ninjaAt,
    })
  })

  test('trade2 entries of another realm are ignored', () => {
    const listed = mergeListed({
      ninja: ninja(['Standard']),
      ninjaAt,
      trade2: [{ id: 'Settlers', realm: 'pc' }],
      trade2At,
    })
    expect(listed.map(l => l.name)).toEqual(['Standard'])
  })

  test('duplicates collapse', () => {
    const listed = mergeListed({
      ninja: ninja(['Standard', 'Standard']),
      ninjaAt,
      trade2: null,
      trade2At,
    })
    expect(listed).toHaveLength(1)
  })

  test('sorted by name', () => {
    const listed = mergeListed({
      ninja: ninja(['C', 'A', 'B']),
      ninjaAt,
      trade2: null,
      trade2At,
    })
    expect(listed.map(l => l.name)).toEqual(['A', 'B', 'C'])
  })

  test('poe.ninja uses name, trade2 uses id', () => {
    const listed = mergeListed({
      ninja: [{ id: 'x', name: 'Y' } as { name: string }],
      ninjaAt,
      trade2: [
        { id: 'P', realm: 'poe2', text: 'Q' } as { id: string; realm: string },
      ],
      trade2At,
    })
    expect(listed.map(l => l.name)).toEqual(['P', 'Y'])
  })

  test('hardcore comes from the name', () => {
    const listed = mergeListed({
      ninja: ninja(['HC Forbidden Rites', 'Hardcore', 'Forbidden Rites']),
      ninjaAt,
      trade2: null,
      trade2At,
    })
    expect(Object.fromEntries(listed.map(l => [l.name, l.hardcore]))).toEqual({
      'Forbidden Rites': false,
      'HC Forbidden Rites': true,
      Hardcore: true,
    })
  })
})
