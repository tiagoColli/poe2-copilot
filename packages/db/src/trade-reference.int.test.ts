import { afterAll, describe, expect, test, vi } from 'vitest'
import { importCurrent } from './reference.ts'
import {
  refTradeFilters,
  refTradeItems,
  refTradeStatic,
  refTradeStats,
} from './schema/index.ts'
import { testConfig } from './test-databases.ts'
import { createTestDb, withRollback } from './testing.ts'
import {
  tradeFilters,
  tradeItems,
  tradeStatic,
  tradeStats,
} from './trade-reference.ts'

vi.setConfig({ testTimeout: 30_000 })

const handle = createTestDb(testConfig())
const { db } = handle

afterAll(async () => {
  await handle.close()
})

const group = { id: 'explicit', label: 'Explicit' }
const data = (entry: object) => ({ group, entry })

function statRow(statId: string, text: string) {
  return { statId, text, data: data({ id: statId, text, type: 'explicit' }) }
}

function itemRow(type: string, name: string, disc: string) {
  return { type, name, disc, data: data({ type, name, disc }) }
}

describe('the trade2 reference helpers', () => {
  test('Q1: every helper returns an empty list for an empty table', async () => {
    await withRollback(db, async tx => {
      expect(await tradeStats(tx)).toEqual([])
      expect(await tradeItems(tx)).toEqual([])
      expect(await tradeStatic(tx)).toEqual([])
      expect(await tradeFilters(tx)).toEqual([])
    })
  })

  test('Q2: stats come ordered by stat id, then text', async () => {
    await withRollback(db, async tx => {
      await importCurrent(tx, refTradeStats, [
        statRow('b.1', 'x'),
        statRow('a.1', 'z'),
        statRow('a.1', 'y'),
      ])
      const rows = await tradeStats(tx)
      expect(rows.map(row => `${row.statId}/${row.text}`)).toEqual([
        'a.1/y',
        'a.1/z',
        'b.1/x',
      ])
    })
  })

  test('Q3: items come ordered by type, then name, then disc', async () => {
    await withRollback(db, async tx => {
      await importCurrent(tx, refTradeItems, [
        itemRow('Gold Ring', 'Andvarius', ''),
        itemRow('Furtive Wraps', 'Hand of Wisdom and Action', 'legacy'),
        itemRow('Furtive Wraps', '', ''),
        itemRow('Furtive Wraps', 'Hand of Wisdom and Action', ''),
      ])
      const rows = await tradeItems(tx)
      expect(rows.map(row => [row.type, row.name, row.disc])).toEqual([
        ['Furtive Wraps', '', ''],
        ['Furtive Wraps', 'Hand of Wisdom and Action', ''],
        ['Furtive Wraps', 'Hand of Wisdom and Action', 'legacy'],
        ['Gold Ring', 'Andvarius', ''],
      ])
    })
  })

  test('Q4: each helper returns its keys with the group and the entry', async () => {
    await withRollback(db, async tx => {
      const filterGroup = { id: 'type_filters', hidden: false }
      await importCurrent(tx, refTradeStats, [statRow('a.1', 'x')])
      await importCurrent(tx, refTradeItems, [itemRow('Ring', '', '')])
      await importCurrent(tx, refTradeStatic, [
        {
          staticId: 'chaos',
          data: data({ id: 'chaos', text: 'Chaos Orb' }),
        },
      ])
      await importCurrent(tx, refTradeFilters, [
        {
          filterId: 'category',
          data: { group: filterGroup, entry: { id: 'category' } },
        },
      ])
      expect(await tradeStats(tx)).toEqual([
        {
          statId: 'a.1',
          text: 'x',
          group,
          entry: { id: 'a.1', text: 'x', type: 'explicit' },
        },
      ])
      expect(await tradeItems(tx)).toEqual([
        {
          type: 'Ring',
          name: '',
          disc: '',
          group,
          entry: { type: 'Ring', name: '', disc: '' },
        },
      ])
      expect(await tradeStatic(tx)).toEqual([
        {
          staticId: 'chaos',
          group,
          entry: { id: 'chaos', text: 'Chaos Orb' },
        },
      ])
      expect(await tradeFilters(tx)).toEqual([
        {
          filterId: 'category',
          group: filterGroup,
          entry: { id: 'category' },
        },
      ])
    })
  })
})
