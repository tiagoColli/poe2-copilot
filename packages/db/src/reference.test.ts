import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, expectTypeOf, test } from 'vitest'
import { casing } from './casing.ts'
import type { Db } from './client.ts'
import {
  chunk,
  findDuplicateKeys,
  importCurrent,
  importLockKey,
  missingKeysCondition,
  type ImportRow,
} from './reference.ts'
import { refMods } from './schema/index.ts'
import { refKeyNames, refTable } from './schema/ref-table.ts'
import { referenceError } from './test-fixture.ts'

const dialect = new PgDialect({ casing })
const pairs = refTable('ref_pairs', ['b', 'a'])

const untouchable = new Proxy<Db>({} as never, {
  get(_target, property) {
    throw new Error(`database touched: ${String(property)}`)
  },
})

describe('chunk', () => {
  const items = Array.from({ length: 2500 }, (_, i) => i)

  test('splits 2,500 rows into 1,000, 1,000 and 500, keeping order', () => {
    const chunks = chunk(items, 1000)
    expect(chunks.map(part => part.length)).toEqual([1000, 1000, 500])
    expect(chunks.flat()).toEqual(items)
  })

  test('keeps exactly one chunk of the chunk size', () => {
    expect(chunk(items.slice(0, 1000), 1000)).toHaveLength(1)
  })

  test('returns no chunk for no rows', () => {
    expect(chunk([], 1000)).toEqual([])
  })
})

describe('findDuplicateKeys', () => {
  test('reports each repeated key once, in first-seen order', () => {
    const rows = ['a', 'b', 'a', 'c', 'b', 'a'].map(modId => ({ modId }))
    expect(findDuplicateKeys(rows, ['modId'])).toEqual([['a'], ['b']])
  })

  test('compares every key column of a two-key row', () => {
    const rows = [
      { a: '1', b: 'x' },
      { a: '1', b: 'y' },
      { a: '1', b: 'x' },
    ]
    expect(findDuplicateKeys(rows, ['a', 'b'])).toEqual([['1', 'x']])
  })

  test('returns [] when no key repeats', () => {
    const rows = [{ modId: 'a' }, { modId: 'b' }]
    expect(findDuplicateKeys(rows, ['modId'])).toEqual([])
  })

  test('two-key rows that share one column, or concatenate the same, are not duplicates', () => {
    const sameLast = [
      { a: '1', b: 'x' },
      { a: '2', b: 'x' },
    ]
    expect(findDuplicateKeys(sameLast, ['a', 'b'])).toEqual([])
    const sameJoined = [
      { a: 'ab', b: 'c' },
      { a: 'a', b: 'bc' },
    ]
    expect(findDuplicateKeys(sameJoined, ['a', 'b'])).toEqual([])
  })
})

describe('refKeyNames', () => {
  test('refKeyNames returns the key columns in declaration order', () => {
    expect(refKeyNames(pairs)).toEqual(['b', 'a'])
    expect(refKeyNames(refMods)).toEqual(['modId'])
  })
})

describe('missingKeysCondition', () => {
  test('missingKeysCondition binds one array parameter per key column, whatever the number of keys', () => {
    const three = ['a', 'b', 'c'].map(modId => ({ modId }))
    const one = dialect.sqlToQuery(missingKeysCondition(refMods, three))
    expect(one.params).toEqual([['a', 'b', 'c']])
    expect(one.sql).toBe(
      '("ref_mods"."mod_id") not in (select * from unnest($1::text[]))',
    )

    const many = Array.from({ length: 70_000 }, (_, i) => ({
      modId: String(i),
    }))
    expect(
      dialect.sqlToQuery(missingKeysCondition(refMods, many)).params,
    ).toHaveLength(1)

    const rows = [
      { b: 'x', a: '1' },
      { b: 'y', a: '1' },
      { b: 'x', a: '2' },
    ]
    const two = dialect.sqlToQuery(missingKeysCondition(pairs, rows))
    expect(two.params).toEqual([
      ['x', 'y', 'x'],
      ['1', '1', '2'],
    ])
    expect(two.sql).toBe(
      '("ref_pairs"."b", "ref_pairs"."a") not in (select * from unnest($1::text[], $2::text[]))',
    )
  })
})

describe('importLockKey', () => {
  test('the lock key names the table', () => {
    const query = dialect.sqlToQuery(importLockKey(refMods))
    expect(query.sql).toBe("hashtextextended('ref:' || $1::text, 0)")
    expect(query.params).toEqual(['ref_mods'])
  })
})

describe('importCurrent input checks', () => {
  test('importCurrent refuses an empty input before touching the database', async () => {
    const error = await referenceError(importCurrent(untouchable, refMods, []))
    expect(error.message).toBe(
      'refusing to import nothing into ref_mods; pass { allowEmpty: true }',
    )
    expect(error.cause).toBeUndefined()
  })

  test('importCurrent refuses duplicate keys before touching the database', async () => {
    const rows: ImportRow<typeof refMods>[] = [
      'a',
      'a',
      'a',
      'b',
      'b',
      'c',
    ].map(modId => ({ modId, data: {} }))
    const error = await referenceError(
      importCurrent(untouchable, refMods, rows),
    )
    expect(error.message).toBe(
      'duplicate keys in ref_mods input: modId=a; modId=b',
    )
    expect(error.cause).toBeUndefined()
  })

  test('importCurrent refuses a repeated pair of two key columns', async () => {
    const error = await referenceError(
      importCurrent(untouchable, pairs, [
        { b: 'x', a: '1', data: {} },
        { b: 'x', a: '1', data: {} },
      ]),
    )
    expect(error.message).toBe('duplicate keys in ref_pairs input: b=x, a=1')
  })

  test.each([
    ['a number', 1, 'modId=1'],
    ['null', null, 'modId=null'],
    ['undefined', undefined, 'modId=undefined'],
    ['a bigint', 1n, 'modId=1'],
  ])(
    'importCurrent refuses a key that is %s before touching the database',
    async (_label, modId, shown) => {
      const rows = [
        { modId: '1', data: {} },
        { modId, data: {} },
      ] as unknown as ImportRow<typeof refMods>[]
      const error = await referenceError(
        importCurrent(untouchable, refMods, rows),
      )
      expect(error.message).toBe(
        `key columns must be strings: ref_mods input row 1 has ${shown}`,
      )
    },
  )

  test('ImportRow needs every key column and non-null data, nothing else', () => {
    type ModRow = ImportRow<typeof refMods>
    expectTypeOf<keyof ModRow>().toEqualTypeOf<'modId' | 'data'>()
    expectTypeOf<ModRow['modId']>().toEqualTypeOf<string>()
    const row: ModRow = { modId: 'a', data: { x: 1 } }
    // @ts-expect-error modId is missing
    const missing: ModRow = { data: {} }
    // @ts-expect-error data cannot be null
    const nullData: ModRow = { modId: 'a', data: null }
    expect([row, missing, nullData]).toHaveLength(3)
  })

  test('a string is valid data', () => {
    const row: ImportRow<typeof refMods> = { modId: 'a', data: 'text' }
    expect(row.data).toBe('text')
  })
})
