import { describe, expect, test } from 'vitest'
import {
  trade2DataRecordEntries,
  trade2DataTrims,
} from './trade2-data-fixtures.ts'

type Entries = Record<string, unknown>[]

const buffer = (result: unknown) => Buffer.from(JSON.stringify({ result }))

function trimmed(
  dataset: keyof typeof trade2DataTrims,
  result: unknown,
): { id: string; entries: Entries }[] {
  const out = trade2DataTrims[dataset](buffer(result))
  return (JSON.parse(out.toString('utf8')) as { result: never }).result
}

const stat = (id: string, text: string) => ({ id, text, type: 'explicit' })
const numbered = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, i) => stat(`${prefix}.${String(i)}`, 'x'))

const ids = (group: { entries: Entries } | undefined) =>
  group?.entries.map(entry => entry.id)

describe('stats trim', () => {
  test('T1: the first 10 of each group plus every entry of the first 2 repeated ids', () => {
    const a = [
      ...numbered(12, 'a'),
      stat('a.rep', 'one'),
      stat('a.rep', 'two'),
      stat('a.late', 'x'),
    ]
    const b = [...numbered(10, 'b'), stat('b.rep', 'one'), stat('b.rep', 'two')]
    const [first, second] = trimmed('stats', [
      { id: 'A', entries: a },
      { id: 'B', entries: b },
    ])
    expect(first?.entries).toEqual([
      ...a.slice(0, 10),
      stat('a.rep', 'one'),
      stat('a.rep', 'two'),
    ])
    expect(second?.entries).toEqual(b)
  })

  test('T2: no repeated id keeps only the first 10 of each group', () => {
    const [group] = trimmed('stats', [{ id: 'A', entries: numbered(15, 'a') }])
    expect(group?.entries).toHaveLength(10)
  })

  test('T3: only the first 2 repeated ids are added', () => {
    const entries = [
      ...numbered(10, 'a'),
      stat('r1', 'x'),
      stat('r1', 'y'),
      stat('r2', 'x'),
      stat('r2', 'y'),
      stat('r3', 'x'),
      stat('r3', 'y'),
    ]
    const [group] = trimmed('stats', [{ id: 'A', entries }])
    expect(ids(group)).toEqual([
      ...numbered(10, 'a').map(entry => entry.id),
      'r1',
      'r1',
      'r2',
      'r2',
    ])
  })
})

describe('items trim', () => {
  test('T4: the first 10 plus the first 2 uniques and the first entry with disc, each once', () => {
    const base = (i: number) => ({ type: `Base ${String(i)}` })
    const unique = (name: string, extra: object = {}) => ({
      type: 'Wraps',
      name,
      flags: { unique: true },
      ...extra,
    })
    const entries = [
      ...Array.from({ length: 12 }, (_, i) => base(i)),
      unique('U1'),
      unique('U2'),
      unique('U3', { disc: 'legacy' }),
      unique('U4', { disc: 'legacy' }),
    ]
    const [group] = trimmed('items', [{ id: 'A', entries }])
    expect(group?.entries.map(entry => entry.name ?? entry.type)).toEqual([
      ...entries.slice(0, 10).map(entry => entry.type),
      'U1',
      'U2',
      'U3',
    ])
  })

  test('T4b: a disc entry among the first uniques is kept once', () => {
    const entries = [
      ...Array.from({ length: 11 }, (_, i) => ({ type: `Base ${String(i)}` })),
      { type: 'W', name: 'U1', disc: 'legacy', flags: { unique: true } },
    ]
    const [group] = trimmed('items', [{ id: 'A', entries }])
    expect(group?.entries).toHaveLength(11)
  })
})

describe('static trim', () => {
  test('T5: the first 5 plus the first separator of each group; an empty group stays', () => {
    const entry = (id: string) => ({ id, text: id === 'sep' ? '' : id })
    const entries = [
      ...Array.from({ length: 6 }, (_, i) => entry(`c${String(i)}`)),
      entry('sep'),
      entry('late'),
    ]
    const [group, misc] = trimmed('static', [
      { id: 'Currency', entries },
      { id: 'Misc', entries: [] },
    ])
    expect(ids(group)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'sep'])
    expect(misc).toEqual({ id: 'Misc', entries: [] })
  })
})

describe('record entries', () => {
  test('T7: one entry per dataset under trade2-data/, filters untrimmed', () => {
    const entries = trade2DataRecordEntries()
    expect(entries.map(entry => entry.file)).toEqual([
      'trade2-data/stats.json',
      'trade2-data/items.json',
      'trade2-data/static.json',
      'trade2-data/filters.json',
    ])
    expect(entries.map(entry => entry.trim !== undefined)).toEqual([
      true,
      true,
      true,
      false,
    ])
  })
})
