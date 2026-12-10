import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readSnapshotEntries } from '@poe2/core/http-snapshots'
import { describe, expect, test } from 'vitest'

const RECORDINGS = ['text-answer', 'tool-call-step1', 'tool-call-step2']

const dir = join(import.meta.dirname, 'fixtures', 'openrouter')
const files = RECORDINGS.map(name => join(dir, `${name}.json`))

describe('the recorded OpenRouter streams', () => {
  test('the recordings are valid snapshot files and hold no key', async () => {
    const entries = await readSnapshotEntries(files)
    expect(entries).toHaveLength(3)
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      expect(text).not.toMatch(/sk-or-/)
      expect(text.toLowerCase()).not.toContain('authorization')
    }
  })
})
