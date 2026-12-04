import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { migrationsFolder } from './migrate.ts'

type Entry = { idx: number; when: number; tag: string }

function orderProblems(entries: readonly Entry[]): string[] {
  const sorted = [...entries].sort((a, b) => a.idx - b.idx)
  return sorted.slice(1).flatMap((entry, i) => {
    const previous = sorted[i]
    return previous && entry.when <= previous.when
      ? [`${entry.tag} is not newer than ${previous.tag}`]
      : []
  })
}

function fileProblems(
  entries: readonly Entry[],
  sqlFiles: readonly string[],
): string[] {
  const tags = new Set(entries.map(entry => entry.tag))
  const files = new Set(sqlFiles.map(file => file.replace(/\.sql$/, '')))
  return [
    ...[...tags]
      .filter(tag => !files.has(tag))
      .map(tag => `${tag}.sql is missing`),
    ...[...files]
      .filter(file => !tags.has(file))
      .map(file => `${file}.sql is not in the journal`),
  ]
}

const journal = JSON.parse(
  readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
) as { entries: Entry[] }
const sqlFiles = readdirSync(migrationsFolder).filter(file =>
  file.endsWith('.sql'),
)

describe('migration journal', () => {
  test('journal entries are in increasing `when` order', () => {
    expect(journal.entries.length).toBeGreaterThan(0)
    expect(orderProblems(journal.entries)).toEqual([])
  })

  test('every journal tag has its SQL file and every SQL file is in the journal', () => {
    expect(fileProblems(journal.entries, sqlFiles)).toEqual([])
  })

  test('reports an entry older than the one before it, naming both tags', () => {
    const entries = [
      { idx: 0, when: 200, tag: '0000_a' },
      { idx: 1, when: 100, tag: '0001_b' },
    ]
    expect(orderProblems(entries)).toEqual(['0001_b is not newer than 0000_a'])
  })

  test('reports an entry with the same `when` as the one before it', () => {
    const entries = [
      { idx: 0, when: 100, tag: '0000_a' },
      { idx: 1, when: 100, tag: '0001_b' },
    ]
    expect(orderProblems(entries)).toEqual(['0001_b is not newer than 0000_a'])
  })

  test('reports a tag without SQL and SQL without a tag', () => {
    const entries = [{ idx: 0, when: 1, tag: '0000_a' }]
    expect(fileProblems(entries, ['0001_b.sql'])).toEqual([
      '0000_a.sql is missing',
      '0001_b.sql is not in the journal',
    ])
  })
})
