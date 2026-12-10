import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import * as shapes from './index.ts'
import { kbSearchOutput, leagueStateOutput } from './tool-outputs.ts'

const dir = join(import.meta.dirname, 'fixtures', 'outputs')

const schemas = {
  'league-state.json': leagueStateOutput,
  'kb-search.json': kbSearchOutput,
}

describe('the recorded tool results', () => {
  test('every recorded result parses with its tool output schema', () => {
    const files = readdirSync(dir)
    expect(files.sort()).toEqual(Object.keys(schemas).sort())
    for (const file of files) {
      const schema = schemas[file as keyof typeof schemas]
      const value: unknown = JSON.parse(readFileSync(join(dir, file), 'utf8'))
      expect(schema.safeParse(value).success, file).toBe(true)
    }
  })

  test('the package exports the origin and output schemas the cards use', () => {
    for (const name of [
      'originSchema',
      'originsSchema',
      'leagueStateOutput',
      'kbSearchOutput',
    ]) {
      expect(shapes, name).toHaveProperty(name)
    }
  })
})
