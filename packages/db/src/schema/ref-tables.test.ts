import { describe, expect, test } from 'vitest'
import { ReferenceDataError } from '../reference-error.ts'
import { createTableSql } from '../test-fixture.ts'
import {
  refAscendancies,
  refAugments,
  refBaseItems,
  refFlavour,
  refItemClasses,
  refKeywords,
  refMods,
  refModsByBase,
  refSkillGems,
  refStatsByFile,
  refStatTranslations,
  refStatValueHandlers,
  refTagDetails,
  refTradeFilters,
  refTradeItems,
  refTradeStatic,
  refTradeStats,
  refTreeEdges,
  refTreeNodes,
  refUniques,
} from './index.ts'
import { refKeyNames, refTable, type RefTable } from './ref-table.ts'

async function ddl(table: RefTable) {
  return (await createTableSql(table)).join('\n')
}

const tables: [RefTable, string, string[]][] = [
  [refItemClasses, 'ref_item_classes', ['item_class_id']],
  [refBaseItems, 'ref_base_items', ['base_id']],
  [refMods, 'ref_mods', ['mod_id']],
  [refModsByBase, 'ref_mods_by_base', ['item_class_name', 'tag_set']],
  [refStatValueHandlers, 'ref_stat_value_handlers', ['handler']],
  [refStatTranslations, 'ref_stat_translations', ['stat_ids']],
  [refStatsByFile, 'ref_stats_by_file', ['template']],
  [refUniques, 'ref_uniques', ['name', 'visual_id']],
  [refFlavour, 'ref_flavour', ['flavour_id']],
  [refSkillGems, 'ref_skill_gems', ['gem_id']],
  [refAscendancies, 'ref_ascendancies', ['ascendancy_id']],
  [refAugments, 'ref_augments', ['augment_id']],
  [refKeywords, 'ref_keywords', ['keyword_id']],
  [refTagDetails, 'ref_tag_details', ['tag']],
  [refTreeNodes, 'ref_tree_nodes', ['node_id']],
  [refTreeEdges, 'ref_tree_edges', ['from_id', 'to_id']],
]

describe('the reference tables', () => {
  test.each(tables.map(([table, name, keys]) => [name, table, keys] as const))(
    'each ref table has its key columns, data jsonb and a unique on the keys, and no game_version_id: %s',
    async (name, table, keys) => {
      const sql = await ddl(table)
      expect(sql).toMatch(new RegExp(`^CREATE TABLE "${name}" \\(`))
      expect(sql).toContain('"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL')
      for (const key of keys) expect(sql).toContain(`"${key}" text NOT NULL`)
      expect(sql).toContain('"data" jsonb NOT NULL')
      for (const column of ['created_at', 'updated_at']) {
        expect(sql).toContain(
          `"${column}" timestamp with time zone DEFAULT now() NOT NULL`,
        )
      }
      expect(sql.match(/UNIQUE\(/g)).toHaveLength(1)
      expect(sql).toContain(`UNIQUE(${keys.map(key => `"${key}"`).join(',')})`)
      expect(sql).not.toContain('game_version_id')
      expect(sql).not.toContain('FOREIGN KEY')
    },
  )

  test('there are 16 tables: one per RePoE dataset and two for the passive tree', () => {
    expect(new Set(tables.map(([, name]) => name)).size).toBe(16)
  })
})

const tradeTables: [RefTable, string, string[]][] = [
  [refTradeStats, 'ref_trade_stats', ['stat_id', 'text']],
  [refTradeItems, 'ref_trade_items', ['type', 'name', 'disc']],
  [refTradeStatic, 'ref_trade_static', ['static_id']],
  [refTradeFilters, 'ref_trade_filters', ['filter_id']],
]

describe('the trade2 reference tables', () => {
  test.each(
    tradeTables.map(([table, name, keys]) => [name, table, keys] as const),
  )(
    'each trade2 ref table has its key columns, data jsonb and one unique on the keys: %s',
    async (name, table, keys) => {
      const sql = await ddl(table)
      expect(sql).toMatch(new RegExp(`^CREATE TABLE "${name}" \\(`))
      for (const key of keys) expect(sql).toContain(`"${key}" text NOT NULL`)
      expect(sql).toContain('"data" jsonb NOT NULL')
      expect(sql.match(/UNIQUE\(/g)).toHaveLength(1)
      expect(sql).toContain(`UNIQUE(${keys.map(key => `"${key}"`).join(',')})`)
    },
  )
})

describe('refTable', () => {
  const twoKeys = refTable('ref_pairs', ['b', 'a'])

  test('refTable keeps the key columns in declaration order', async () => {
    expect(refKeyNames(twoKeys)).toEqual(['b', 'a'])
    expect(await ddl(twoKeys)).toContain('UNIQUE("b","a")')
  })

  test.each(['id', 'data', 'createdAt', 'updatedAt'])(
    'refTable refuses a key named like a fixed column: %s',
    key => {
      expect(() => refTable('x', [key])).toThrow(
        new ReferenceDataError(
          `x: key column "${key}" has the name of a fixed column`,
        ),
      )
    },
  )

  test.each(['created_at', 'updated_at'])(
    'refTable refuses a key whose column name is a fixed column: %s',
    key => {
      expect(() => refTable('x', [key])).toThrow(ReferenceDataError)
    },
  )

  test.each([
    [['a', 'a'], 'a'],
    [['modId', 'mod_id'], 'mod_id'],
  ])('refTable refuses two keys with one column name: %j', (keys, column) => {
    expect(() => refTable('x', keys as [string])).toThrow(
      new ReferenceDataError(`x: two key columns are named "${column}"`),
    )
  })

  test('refTable without keys is a type error and throws', () => {
    // @ts-expect-error a table without key columns
    expect(() => refTable('x', [])).toThrow(
      new ReferenceDataError('x: a reference table needs at least one key'),
    )
  })
})
