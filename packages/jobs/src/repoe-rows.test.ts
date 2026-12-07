import {
  importCurrent,
  ReferenceDataError,
  refUniques,
  type Db,
} from '@poe2/db'
import { repoeDatasets } from '@poe2/sources'
import { beforeAll, describe, expect, test } from 'vitest'
import { repoeRows, repoeTables, type RepoeData } from './repoe-rows.ts'
import {
  repoeFixtureData,
  type RepoeFixtureData,
} from './test-repoe-fixtures.ts'

let fixture: RepoeFixtureData

beforeAll(async () => {
  fixture = await repoeFixtureData()
})

const translation = (ids: string[], text: string) => ({
  ids,
  English: [
    {
      condition: ids.map(() => ({})),
      format: ids.map(() => '#'),
      index_handlers: ids.map(() => []),
      string: text,
    },
  ],
})

describe('repoeRows', () => {
  test('there is one transform and one table per dataset', () => {
    expect(Object.keys(repoeRows).sort()).toEqual([...repoeDatasets].sort())
    expect(Object.keys(repoeTables).sort()).toEqual([...repoeDatasets].sort())
  })

  test('base_items gives one row per base keyed by its id, with the whole record', () => {
    const { rows, skipped, warnings } = repoeRows.base_items(fixture.base_items)
    expect(rows).toHaveLength(Object.keys(fixture.base_items).length)
    const ring = rows.find(
      row => row.baseId === 'Metadata/Items/Rings/FourRing1',
    )
    expect(ring?.data).toEqual(
      fixture.base_items['Metadata/Items/Rings/FourRing1'],
    )
    expect([skipped, warnings]).toEqual([0, []])
  })

  test('every dataset of the recorded export gives rows with string keys', () => {
    for (const dataset of repoeDatasets) {
      const transform = repoeRows[dataset] as (data: unknown) => {
        rows: Record<string, unknown>[]
      }
      const { rows } = transform(fixture[dataset])
      expect(rows.length, dataset).toBeGreaterThan(0)
      for (const row of rows) {
        for (const [column, value] of Object.entries(row)) {
          if (column !== 'data') expect(typeof value, dataset).toBe('string')
        }
      }
    }
  })

  test('mods_by_base gives one row per class and tag set', () => {
    const data: RepoeData<'mods_by_base'> = {
      Rings: {
        'ring,default': { bases: ['r1'], mods: {} },
        'ring,unique,default': { bases: ['r2'], mods: {} },
      },
      Amulets: {
        'amulet,default': { bases: ['a1'], mods: {} },
        'amulet,unique,default': { bases: ['a2'], mods: {} },
      },
    }
    expect(
      repoeRows
        .mods_by_base(data)
        .rows.map(({ itemClassName, tagSet }) => [itemClassName, tagSet]),
    ).toEqual([
      ['Rings', 'ring,default'],
      ['Rings', 'ring,unique,default'],
      ['Amulets', 'amulet,default'],
      ['Amulets', 'amulet,unique,default'],
    ])
  })

  test('mods_by_base keeps the class named ""', () => {
    const { rows } = repoeRows.mods_by_base({
      '': { default: { bases: [], mods: {} } },
    })
    expect(rows).toEqual([
      { itemClassName: '', tagSet: 'default', data: { bases: [], mods: {} } },
    ])
  })

  test('the 5 Grip of Kulemak records give 5 rows with different visual ids', () => {
    const grips = repoeRows
      .uniques(fixture.uniques)
      .rows.filter(row => row.name === 'Grip of Kulemak')
    expect(grips).toHaveLength(5)
    expect(new Set(grips.map(row => row.visualId)).size).toBe(5)
  })

  test('a flavour row holds the text as data', () => {
    const { rows } = repoeRows.flavour(fixture.flavour)
    expect(rows).toContainEqual({
      flavourId: 'FourUniqueRing29',
      data: 'Danger is the price of wealth.',
    })
  })

  test('an identical repeated translation gives one row, counted as skipped, with no warning', () => {
    const { rows, skipped, warnings } = repoeRows.stat_translations(
      fixture.stat_translations,
    )
    expect(
      rows.filter(row => row.statIds === 'all_damage_can_ignite'),
    ).toHaveLength(1)
    expect(skipped).toBe(1)
    expect(warnings).toEqual([])
    expect(rows).toHaveLength(fixture.stat_translations.length - 1)
  })

  test('a repeated translation with other text keeps the first, counts it skipped and warns', () => {
    const first = translation(['a', 'b'], 'first {0} {1}')
    const { rows, skipped, warnings } = repoeRows.stat_translations([
      first,
      translation(['c'], '{0}'),
      translation(['a', 'b'], 'second {0} {1}'),
    ])
    expect(rows).toEqual([
      { statIds: 'a,b', data: first },
      { statIds: 'c', data: translation(['c'], '{0}') },
    ])
    expect(skipped).toBe(1)
    expect(warnings).toEqual([
      'repoe stat_translations: a,b is repeated with different text; the first entry is kept',
    ])
  })

  test('a repeat that differs only in key order is identical', () => {
    const entry = translation(['a'], '{0}')
    const reordered = { English: entry.English, ids: entry.ids }
    expect(repoeRows.stat_translations([entry, reordered]).warnings).toEqual([])
  })

  test('a stat id with a comma fails the dataset', () => {
    expect(() =>
      repoeRows.stat_translations([translation(['a,b'], '{0}')]),
    ).toThrow(
      new ReferenceDataError(
        'repoe stat_translations: stat id "a,b" contains a comma',
      ),
    )
  })

  test('two uniques with one name and visual id give two rows; the import refuses them', async () => {
    const unique = {
      name: 'Twin',
      visual_identity: { id: 'Twin1' },
    }
    const { rows } = repoeRows.uniques({ '0': unique, '1': unique })
    expect(rows.map(row => [row.name, row.visualId])).toEqual([
      ['Twin', 'Twin1'],
      ['Twin', 'Twin1'],
    ])
    const untouchable = new Proxy<Db>({} as never, {
      get(_target, property) {
        throw new Error(`database touched: ${String(property)}`)
      },
    })
    await expect(importCurrent(untouchable, refUniques, rows)).rejects.toThrow(
      'duplicate keys in ref_uniques input: name=Twin, visualId=Twin1',
    )
  })
})
