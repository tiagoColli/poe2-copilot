import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { ORIGIN_EXEMPT } from './test-origins.ts'

const readme = readFileSync(
  join(import.meta.dirname, '..', '..', '..', 'README.md'),
  'utf8',
)

describe('README', () => {
  test('the README names every exempt tool', () => {
    for (const name of Object.keys(ORIGIN_EXEMPT)) {
      expect(readme, name).toContain(`\x60${name}\x60`)
    }
  })
})
