import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

const posix = (path: string) => path.split(sep).join('/')

const root = fileURLToPath(new URL('../../../', import.meta.url))

const NETWORK = [
  'createHttpClient',
  '@poe2/sources',
  'undici',
  'fetch(',
  'node:http',
  'node:https',
  'node:net',
]

function modules(): string[] {
  const core = join(root, 'packages/core/src/guide-link')
  const db = join(root, 'packages/db/src')
  return [
    ...readdirSync(core)
      .filter(name => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .map(name => join(core, name)),
    ...readdirSync(db)
      .filter(
        name =>
          name.startsWith('guide-links') &&
          name.endsWith('.ts') &&
          !name.endsWith('.test.ts'),
      )
      .map(name => join(db, name)),
    join(root, 'packages/tools/src/import-guide-links.ts'),
  ]
}

describe('guide links stay off the network', () => {
  test('the guide-link modules import no HTTP client, no source and no socket module', () => {
    const files = modules()
    expect(files.map(file => posix(relative(root, file))).sort()).toEqual([
      'packages/core/src/guide-link/guide-link.ts',
      'packages/core/src/guide-link/index.ts',
      'packages/db/src/guide-links-cli.ts',
      'packages/db/src/guide-links-command.ts',
      'packages/db/src/guide-links.ts',
      'packages/tools/src/import-guide-links.ts',
    ])
    const found = files.flatMap(file => {
      const text = readFileSync(file, 'utf8')
      return NETWORK.filter(word => text.includes(word)).map(
        word => `${posix(relative(root, file))}: ${word}`,
      )
    })
    expect(found).toEqual([])
  })
})
