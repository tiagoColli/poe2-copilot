import { describe, expect, test } from 'vitest'
import { nodeFlags, nodeKind, TREE_NODE_KINDS } from './node-kind.ts'

describe('nodeKind and nodeFlags', () => {
  test.each([
    [{ isKeystone: true }, 'keystone', ['isKeystone']],
    [
      { isNotable: true, isJewelSocket: true },
      'jewel_socket',
      ['isJewelSocket', 'isNotable'],
    ],
    [
      { isNotable: true, isBlighted: true },
      'notable',
      ['isBlighted', 'isNotable'],
    ],
    [
      { isNotable: true, isMultipleChoice: true },
      'notable',
      ['isMultipleChoice', 'isNotable'],
    ],
    [{ isNotable: true, isFree: true }, 'notable', ['isFree', 'isNotable']],
    [{ isMastery: true }, 'mastery', ['isMastery']],
    [{ isAscendancyStart: true }, 'ascendancy_start', ['isAscendancyStart']],
    [{ isGenericAttribute: true }, 'attribute', ['isGenericAttribute']],
    [
      { isJewelSocket: true, isKeystone: true },
      'keystone',
      ['isJewelSocket', 'isKeystone'],
    ],
    [
      { isMastery: true, isJewelSocket: true },
      'jewel_socket',
      ['isJewelSocket', 'isMastery'],
    ],
    [
      { isNotable: true, isMastery: true },
      'mastery',
      ['isMastery', 'isNotable'],
    ],
    [
      { isAscendancyStart: true, isNotable: true },
      'notable',
      ['isAscendancyStart', 'isNotable'],
    ],
    [
      { isGenericAttribute: true, isAscendancyStart: true },
      'ascendancy_start',
      ['isAscendancyStart', 'isGenericAttribute'],
    ],
    [{ isKeystone: 'true', isNotable: 1 }, 'normal', []],
    [{ name: 'Root', stats: [] }, 'normal', []],
    [
      { isSomethingNew: true, isKeystone: false, issue: true },
      'normal',
      ['isSomethingNew'],
    ],
  ])('%j is %s', (record, kind, flags) => {
    expect(nodeFlags(record)).toEqual(flags)
    expect(nodeKind(nodeFlags(record))).toBe(kind)
  })

  test('lists every kind', () => {
    expect(TREE_NODE_KINDS).toContain('normal')
    expect(TREE_NODE_KINDS).toHaveLength(7)
  })
})
