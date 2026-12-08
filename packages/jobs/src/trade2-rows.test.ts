import { trade2DataDatasets } from '@poe2/sources'
import { beforeAll, describe, expect, test } from 'vitest'
import { trade2Rows, trade2Tables, type Trade2Data } from './trade2-rows.ts'
import {
  trade2FixtureData,
  type Trade2FixtureData,
} from './test-trade2-fixtures.ts'

let fixture: Trade2FixtureData

beforeAll(async () => {
  fixture = await trade2FixtureData()
})

const stats = (...groups: Trade2Data<'stats'>['result']) => ({ result: groups })
const statEntry = (id: string, text: string, type = 'explicit') => ({
  id,
  text,
  type,
})

function count<K extends string>(
  groups: readonly Record<K, readonly unknown[]>[],
  key: K,
): number {
  return groups.reduce((sum, group) => sum + group[key].length, 0)
}

describe('trade2Rows', () => {
  test('there is one transform and one table per dataset', () => {
    expect(Object.keys(trade2Rows).sort()).toEqual(
      [...trade2DataDatasets].sort(),
    )
    expect(Object.keys(trade2Tables).sort()).toEqual(
      [...trade2DataDatasets].sort(),
    )
  })

  test('R1: a stats entry gives a row keyed by id and text, with its group and the entry', () => {
    const entry = statEntry('explicit.stat_1', '+# to Strength')
    const { rows, skipped } = trade2Rows.stats(
      stats({ id: 'explicit', label: 'Explicit', entries: [entry] }),
    )
    expect(rows).toEqual([
      {
        statId: 'explicit.stat_1',
        text: '+# to Strength',
        data: { group: { id: 'explicit', label: 'Explicit' }, entry },
      },
    ])
    expect(skipped).toBe(0)
  })

  test('R2: one stat id with two texts gives two rows', () => {
    const { rows } = trade2Rows.stats(
      stats({
        id: 'explicit',
        entries: [
          statEntry('explicit.stat_57434274', '#% increased Experience gain'),
          statEntry(
            'explicit.stat_57434274',
            '#% increased Experience gain in Map',
          ),
        ],
      }),
    )
    expect(rows.map(row => row.text)).toEqual([
      '#% increased Experience gain',
      '#% increased Experience gain in Map',
    ])
  })

  test('R3: the same id and text in two groups gives two rows with equal keys', () => {
    const entry = statEntry('x.1', 'same')
    const { rows } = trade2Rows.stats(
      stats(
        { id: 'explicit', entries: [entry] },
        { id: 'implicit', entries: [entry] },
      ),
    )
    expect(rows.map(row => [row.statId, row.text])).toEqual([
      ['x.1', 'same'],
      ['x.1', 'same'],
    ])
    expect(rows.map(row => row.data.group.id)).toEqual(['explicit', 'implicit'])
  })

  test('R4: a rune stat keeps its group apart from the entry type', () => {
    const { rows } = trade2Rows.stats(
      stats({
        id: 'rune',
        entries: [statEntry('rune.stat_1', 'x', 'augment')],
      }),
    )
    expect(rows[0]?.data.group.id).toBe('rune')
    expect(rows[0]?.data.entry.type).toBe('augment')
  })

  test('R5: an item base has an empty name and disc', () => {
    const { rows } = trade2Rows.items({
      result: [{ id: 'a', entries: [{ type: 'Crimson Amulet' }] }],
    })
    expect(rows[0]).toMatchObject({
      type: 'Crimson Amulet',
      name: '',
      disc: '',
    })
  })

  test('R6: a unique keeps its name, disc and flags', () => {
    const entry = {
      type: 'Furtive Wraps',
      name: 'Hand of Wisdom and Action',
      disc: 'legacy',
      flags: { unique: true },
    }
    const { rows } = trade2Rows.items({
      result: [{ id: 'armour', entries: [entry] }],
    })
    expect(rows[0]).toMatchObject({
      type: 'Furtive Wraps',
      name: 'Hand of Wisdom and Action',
      disc: 'legacy',
    })
    expect(rows[0]?.data.entry.flags).toEqual({ unique: true })
  })

  test('R7: separators are dropped and counted', () => {
    const { rows, skipped } = trade2Rows.static({
      result: [
        {
          id: 'Currency',
          entries: [
            { id: 'wisdom', text: 'Scroll of Wisdom' },
            { id: 'sep', text: '' },
            { id: 'transmute', text: 'Orb of Transmutation' },
            { id: 'sep', text: '' },
          ],
        },
      ],
    })
    expect(rows.map(row => row.staticId)).toEqual(['wisdom', 'transmute'])
    expect(skipped).toBe(2)
  })

  test('R8: a separator is the id sep whatever its text', () => {
    const { rows, skipped } = trade2Rows.static({
      result: [{ id: 'g', entries: [{ id: 'sep', text: 'Something' }] }],
    })
    expect(rows).toEqual([])
    expect(skipped).toBe(1)
  })

  test('R9: a filter group without hidden is not hidden', () => {
    const entry = { id: 'category' }
    const { rows } = trade2Rows.filters({
      result: [{ id: 'type_filters', title: 'Type Filters', filters: [entry] }],
    })
    expect(rows).toEqual([
      {
        filterId: 'category',
        data: {
          group: { id: 'type_filters', title: 'Type Filters', hidden: false },
          entry,
        },
      },
    ])
  })

  test('R10: an unknown field of an entry is kept', () => {
    const { rows } = trade2Rows.stats(
      stats({
        id: 'g',
        entries: [{ ...statEntry('a', 'b'), x: 1 }],
      }),
    )
    expect(rows[0]?.data.entry['x']).toBe(1)
  })

  test('R12: a group with a null or missing label is stored without a label', () => {
    const { rows } = trade2Rows.static({
      result: [
        { id: 'Misc', label: null, entries: [{ id: 'a', text: 'A' }] },
        { id: 'Other', entries: [{ id: 'b', text: 'B' }] },
      ],
    })
    expect(rows.map(row => row.data.group)).toEqual([
      { id: 'Misc' },
      { id: 'Other' },
    ])
  })

  test('R13: a hidden filter group stays hidden', () => {
    const { rows } = trade2Rows.filters({
      result: [{ id: 'misc_filters', hidden: true, filters: [{ id: 'x' }] }],
    })
    expect(rows[0]?.data.group).toEqual({ id: 'misc_filters', hidden: true })
  })

  test('R11: every fixture entry gives one row or one skip', () => {
    const expectAll = (
      dataset: string,
      built: { rows: unknown[]; skipped: number },
      entries: number,
    ) => {
      expect(built.rows.length + built.skipped, dataset).toBe(entries)
    }
    const { stats, items, static: staticData, filters } = fixture
    expectAll('stats', trade2Rows.stats(stats), count(stats.result, 'entries'))
    expectAll('items', trade2Rows.items(items), count(items.result, 'entries'))
    expectAll(
      'static',
      trade2Rows.static(staticData),
      count(staticData.result, 'entries'),
    )
    expectAll(
      'filters',
      trade2Rows.filters(filters),
      count(filters.result, 'filters'),
    )
  })
})
