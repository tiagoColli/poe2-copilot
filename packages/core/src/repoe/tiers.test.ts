import { describe, expect, test } from 'vitest'
import { rankTiers, type TierInput } from '../index.ts'

function mod(
  modId: string,
  requiredLevel: number,
  group = 'G',
  generationType = 'prefix',
): TierInput {
  return { modId, generationType, group, requiredLevel }
}

function tiers(entries: TierInput[]) {
  return rankTiers(entries).map(({ modId, tier, tierCount, tied }) => ({
    modId,
    tier,
    tierCount,
    tied,
  }))
}

const fireResistLevels = [1, 12, 24, 36, 48, 60, 71, 82]
const increasedLifeLevels = [1, 6, 16, 24, 33, 38, 46, 54, 60, 65, 70, 75, 80]

describe('rankTiers', () => {
  test('levels 1, 5, 80 get tiers 1, 2, 3 of 3, lowest level first', () => {
    expect(tiers([mod('L1', 1), mod('L2', 5), mod('L3', 80)])).toEqual([
      { modId: 'L1', tier: 1, tierCount: 3, tied: false },
      { modId: 'L2', tier: 2, tierCount: 3, tied: false },
      { modId: 'L3', tier: 3, tierCount: 3, tied: false },
    ])
  })

  test('three mods at one level share tier 1 and are marked tied', () => {
    expect(tiers([mod('A', 40), mod('B', 40), mod('C', 40)])).toEqual([
      { modId: 'A', tier: 1, tierCount: 1, tied: true },
      { modId: 'B', tier: 1, tierCount: 1, tied: true },
      { modId: 'C', tier: 1, tierCount: 1, tied: true },
    ])
  })

  test('a tie below a higher level: tied mods share the tier, ordered by mod id', () => {
    expect(tiers([mod('C', 10), mod('A', 10), mod('B', 20)])).toEqual([
      { modId: 'A', tier: 1, tierCount: 2, tied: true },
      { modId: 'C', tier: 1, tierCount: 2, tied: true },
      { modId: 'B', tier: 2, tierCount: 2, tied: false },
    ])
  })

  test('tied mods given in reverse come out by mod id', () => {
    expect(
      tiers([mod('C', 5), mod('B', 5), mod('A', 5)]).map(t => t.modId),
    ).toEqual(['A', 'B', 'C'])
  })

  test('tiers follow the level, not the input order', () => {
    expect(tiers([mod('X', 82), mod('Y', 1), mod('Z', 48)])).toEqual([
      { modId: 'Y', tier: 1, tierCount: 3, tied: false },
      { modId: 'Z', tier: 2, tierCount: 3, tied: false },
      { modId: 'X', tier: 3, tierCount: 3, tied: false },
    ])
  })

  test('a one-mod group is tier 1 of 1', () => {
    expect(tiers([mod('Only', 30)])).toEqual([
      { modId: 'Only', tier: 1, tierCount: 1, tied: false },
    ])
  })

  test('corrupted mods get no tier', () => {
    expect(
      tiers([
        mod('V1', 1, 'Vaal', 'corrupted'),
        mod('V2', 20, 'Vaal', 'corrupted'),
        mod('V3', 20, 'Vaal', 'corrupted'),
      ]),
    ).toEqual([
      { modId: 'V1', tier: null, tierCount: null, tied: false },
      { modId: 'V2', tier: null, tierCount: null, tied: false },
      { modId: 'V3', tier: null, tierCount: null, tied: false },
    ])
  })

  test('one group name under prefix and suffix is ranked separately', () => {
    expect(
      rankTiers([
        mod('S1', 10, 'Life', 'suffix'),
        mod('P1', 1, 'Life', 'prefix'),
        mod('P2', 50, 'Life', 'prefix'),
      ]).map(({ modId, generationType, tier, tierCount }) => [
        modId,
        generationType,
        tier,
        tierCount,
      ]),
    ).toEqual([
      ['P1', 'prefix', 1, 2],
      ['P2', 'prefix', 2, 2],
      ['S1', 'suffix', 1, 1],
    ])
  })

  test('FireResist1…8 on one group get tiers 1…8 of 8, lowest level first', () => {
    const entries = fireResistLevels
      .map((level, i) =>
        mod(`FireResist${String(i + 1)}`, level, 'FireResistance', 'suffix'),
      )
      .reverse()
    const ranked = rankTiers(entries)
    expect(ranked.find(t => t.modId === 'FireResist8')).toMatchObject({
      tier: 8,
      tierCount: 8,
    })
    expect(ranked.find(t => t.modId === 'FireResist1')).toMatchObject({
      tier: 1,
      tierCount: 8,
    })
    expect(ranked.map(t => t.tier)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  test('IncreasedLife1…13 get tiers 1…13 of 13', () => {
    const ranked = rankTiers(
      increasedLifeLevels.map((level, i) =>
        mod(`IncreasedLife${String(i + 1)}`, level, 'IncreasedLife'),
      ),
    )
    expect(ranked.map(t => [t.modId, t.tier, t.tierCount])).toEqual(
      increasedLifeLevels.map((_level, i) => [
        `IncreasedLife${String(i + 1)}`,
        i + 1,
        13,
      ]),
    )
  })

  test('output runs prefix, suffix, corrupted, then by group', () => {
    expect(
      rankTiers([
        mod('C', 1, 'A', 'corrupted'),
        mod('S', 1, 'A', 'suffix'),
        mod('P2', 1, 'B', 'prefix'),
        mod('P1', 1, 'A', 'prefix'),
      ]).map(t => t.modId),
    ).toEqual(['P1', 'P2', 'S', 'C'])
  })

  test('keeps the fields it was given', () => {
    const [ranked] = rankTiers([{ ...mod('M', 1), extra: 'kept' }])
    expect(ranked?.extra).toBe('kept')
  })

  test('an empty list gives an empty list', () => {
    expect(rankTiers([])).toEqual([])
  })
})
