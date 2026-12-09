import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { TOTAL_KEYS } from './totals.ts'

const readme = readFileSync(join(import.meta.dirname, 'README.md'), 'utf8')
const keys = readme
  .split('\n')
  .filter(line => line.startsWith('| `'))
  .map(line =>
    line
      .split('|')
      .map(cell => cell.trim())[1]
      ?.replaceAll('`', ''),
  )

describe('README', () => {
  test('the totals table lists exactly the keys that are counted', () => {
    expect([...keys].sort()).toEqual(TOTAL_KEYS.map(total => total.key).sort())
  })
})
