import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { listFixtures, readFixtureText } from './test-fixtures.ts'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

function fixtureDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'item-fixtures-'))
  dirs.push(dir)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return dir
}

describe('fixture loader', () => {
  test('drops the label line and reports a fixture without one', () => {
    expect(
      readFixtureText('## 0.5.5 · copied 2026-12-08\nRarity: Rare\nA\nB\n'),
    ).toEqual({
      label: '0.5.5 · copied 2026-12-08',
      text: 'Rarity: Rare\nA\nB\n',
    })
    expect(readFixtureText('Rarity: Rare\nA\n')).toEqual({
      label: undefined,
      text: 'Rarity: Rare\nA\n',
    })
  })

  test('lists every fixture with its source, item and format', () => {
    const dir = fixtureDir({
      'ee2/rare-bow.advanced.txt': '## synthetic\nRarity: Rare\nA\nB\n',
      'ee2/rare-bow.advanced.expected.json': '{}',
      '0.5.5/ring.plain.txt': 'Rarity: Rare\nA\nB\n',
      'ee2/notes.md': 'ignored',
    })
    expect(
      listFixtures(dir).map(({ name, source, item, format, label }) => ({
        name,
        source,
        item,
        format,
        label,
      })),
    ).toEqual([
      {
        name: '0.5.5/ring.plain',
        source: '0.5.5',
        item: 'ring',
        format: 'plain',
        label: undefined,
      },
      {
        name: 'ee2/rare-bow.advanced',
        source: 'ee2',
        item: 'rare-bow',
        format: 'advanced',
        label: 'synthetic',
      },
    ])
  })
})
