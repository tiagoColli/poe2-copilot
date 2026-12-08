import { beforeAll, describe, expect, test } from 'vitest'
import type { TreeExport } from '@poe2/sources'
import { treeFixtureData } from './test-tree-fixtures.ts'
import { treeRows, type TreeRows } from './tree-rows.ts'

let data: TreeExport
let rows: TreeRows

beforeAll(async () => {
  data = await treeFixtureData()
  rows = treeRows(data)
})

const nodeData = (nodeId: string) => {
  const row = rows.nodes.find(each => each.nodeId === nodeId)
  if (row === undefined) throw new Error(`no row for node ${nodeId}`)
  return row.data as Record<string, unknown>
}

describe('treeRows on the recorded export', () => {
  test('every node gets id, name, stats, kind, flags and its ascendancy', () => {
    expect(nodeData('18684')).toMatchObject({
      name: 'Avatar of Fire',
      searchName: 'Avatar of Fire',
      stats: [
        '75% of Damage Converted to Fire Damage\nDeal no Non-Fire Damage',
      ],
      kind: 'keystone',
      flags: ['isKeystone'],
      ascendancyId: null,
      ascendancyName: null,
      record: { id: 'passive_keystone_avatar_of_fire' },
    })
  })

  test('the name is kept as published and searchName has no markup', () => {
    expect(nodeData('55190')).toMatchObject({
      name: '[Jewel] Socket',
      searchName: 'Jewel Socket',
    })
  })

  test('stats are kept as published, markup included', () => {
    expect(nodeData('17894')['stats']).toEqual([
      '20% increased Physical Damage with Bows',
      '[Bow|Bow] [Attack|Attacks] have [CullingStrike|Culling Strike]',
    ])
  })

  test('an ascendancy start carries the ascendancy id and its name', () => {
    expect(nodeData('42761')).toMatchObject({
      kind: 'ascendancy_start',
      ascendancyId: 'Druid1',
      ascendancyName: 'Oracle',
    })
  })

  test('an ascendancy no class names has a null name', () => {
    expect(nodeData('41311')).toMatchObject({
      name: '',
      searchName: '',
      ascendancyId: 'Templar1',
      ascendancyName: null,
    })
  })

  test('root has no name or stats and is a normal node', () => {
    expect(rows.nodes.find(each => each.nodeId === 'root')?.data).toMatchObject(
      { name: '', stats: [], kind: 'normal', flags: [] },
    )
  })

  test('an edge from root keeps both ends as text', () => {
    const edge = rows.edges.find(
      each => each.fromId === 'root' && each.toId === '50459',
    )
    expect(edge?.data).toEqual({ from: 'root', to: 50459 })
  })

  test('a self loop is one row', () => {
    expect(
      rows.edges.filter(
        each => each.fromId === '35653' && each.toId === '35653',
      ),
    ).toHaveLength(1)
  })

  test('an edge keeps its orbit fields in data', () => {
    const curved = rows.edges.find(each => 'orbit' in (each.data as object))
    expect(curved?.data).toHaveProperty('orbit')
  })

  test('the counts equal the export’s nodes and edges', () => {
    expect(rows.nodes).toHaveLength(Object.keys(data.nodes).length)
    expect(rows.edges).toHaveLength(data.edges.length)
  })
})
