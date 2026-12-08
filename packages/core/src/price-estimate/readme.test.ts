import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { DEFAULT_ADVICE_OPTIONS, DEFAULT_ESTIMATE_OPTIONS } from './options.ts'

const readme = readFileSync(join(import.meta.dirname, 'README.md'), 'utf8')
const rows = readme
  .split('\n')
  .filter(line => line.startsWith('| `'))
  .map(line => line.split('|').map(cell => cell.trim()))

describe('README', () => {
  test("every default option is written in the README's defaults table", () => {
    const defaults = { ...DEFAULT_ESTIMATE_OPTIONS, ...DEFAULT_ADVICE_OPTIONS }
    for (const [name, value] of Object.entries(defaults)) {
      const row = rows.find(cells => cells[1] === `\`${name}\``)
      expect(row, name).toBeDefined()
      expect(row?.[2], name).toBe(String(value))
    }
  })
})
