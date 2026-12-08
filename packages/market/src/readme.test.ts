import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { MARKET_THRESHOLDS } from './thresholds.ts'

const readme = readFileSync(
  join(import.meta.dirname, '..', 'README.md'),
  'utf8',
)
const rows = readme
  .split('\n')
  .filter(line => line.startsWith('| `'))
  .map(line => line.split('|').map(cell => cell.trim()))

function leaves(value: unknown, path: string): [string, string][] {
  if (Array.isArray(value)) return [[path, (value as unknown[]).join(', ')]]
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, inner]) =>
      leaves(inner, path === '' ? key : `${path}.${key}`),
    )
  }
  return [[path, String(value)]]
}

describe('README', () => {
  test('every MARKET_THRESHOLDS value is written in the README table', () => {
    for (const [path, value] of leaves(MARKET_THRESHOLDS, '')) {
      const row = rows.find(cells => cells[1] === `\`${path}\``)
      expect(row, path).toBeDefined()
      expect(row?.[2], path).toBe(value)
    }
  })
})
