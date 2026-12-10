import { globSync, readFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { join, sep } from 'node:path'
import { describe, expect, test } from 'vitest'

const dir = join(import.meta.dirname, '..')
const { dependencies } = JSON.parse(
  readFileSync(join(dir, 'package.json'), 'utf8'),
) as { dependencies: Record<string, string> }

const sources = globSync('src/**/*.ts', { cwd: dir })
  .map(file => file.split(sep).join('/'))
  .filter(
    file =>
      !/\.(int\.)?test\.ts$/.test(file) &&
      !/(^|\/)test-[^/]*\.ts$/.test(file) &&
      !file.endsWith('testing.ts'),
  )

function packageOf(specifier: string): string | undefined {
  if (specifier.startsWith('.') || specifier.startsWith('node:')) {
    return undefined
  }
  if (builtinModules.includes(specifier.split('/')[0] ?? '')) return undefined
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

/** Runtime imports only: `import type` and type-only specifiers are erased. */
function runtimeImports(text: string): string[] {
  const found: string[] = []
  const statement = /^(?:import|export)\s+(type\s+)?[^;]*?\sfrom\s+'([^']+)'/gm
  for (const match of text.matchAll(statement)) {
    if (match[1] === undefined && match[2] !== undefined) found.push(match[2])
  }
  for (const match of text.matchAll(/import\(\s*'([^']+)'\s*\)/g)) {
    if (match[1] !== undefined) found.push(match[1])
  }
  return found
}

describe('apps/server dependencies', () => {
  test('every runtime import of apps/server is a dependency', () => {
    const missing = new Set<string>()
    for (const file of sources) {
      const text = readFileSync(join(dir, file), 'utf8')
      for (const specifier of runtimeImports(text)) {
        const name = packageOf(specifier)
        if (name !== undefined && !(name in dependencies)) {
          missing.add(`${name} (${file})`)
        }
      }
    }
    expect([...missing]).toEqual([])
  })
})
