import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

const LOOP_FILES = [
  'run-turn.ts',
  'tools.ts',
  'model-guard.ts',
  'errors.ts',
  'limits.ts',
]

const FORBIDDEN = [
  /^@poe2\/db(\/|$)/,
  /^pg$/,
  /^drizzle-orm(\/|$)/,
  /^node:https?$/,
  /^node:net$/,
  /^undici$/,
  /^@openrouter\/ai-sdk-provider$/,
  /(^|\/)http\.ts$/,
  /(^|\/)runtime\.ts$/,
]

/** Every module a file imports or re-exports, statically or with `import()`. */
function specifiers(text: string): string[] {
  const found = [
    ...text.matchAll(/^(?:import|export)\s[^;]*?\sfrom\s+'([^']+)'/gm),
    ...text.matchAll(/^import\s+'([^']+)'/gm),
    ...text.matchAll(/import\(\s*'([^']+)'\s*\)/g),
  ]
  return found.flatMap(match => match[1] ?? [])
}

function forbiddenImports(text: string): string[] {
  return specifiers(text).filter(specifier =>
    FORBIDDEN.some(pattern => pattern.test(specifier)),
  )
}

describe('the loop is pure', () => {
  test('the loop files import no database, no http server and no network module', () => {
    for (const file of LOOP_FILES) {
      const path = join(import.meta.dirname, file)
      expect(existsSync(path), `${file} exists`).toBe(true)
      expect(forbiddenImports(readFileSync(path, 'utf8')), file).toEqual([])
    }
  })

  test('the probe fails on a forbidden import', () => {
    const text = [
      "import { createDb } from '@poe2/db'",
      "import { createServer } from 'node:http'",
      "import type { Runtime } from '../runtime.ts'",
      "const lazy = await import('undici')",
      "import { z } from 'zod'",
    ].join('\n')
    expect(forbiddenImports(text)).toEqual([
      '@poe2/db',
      'node:http',
      '../runtime.ts',
      'undici',
    ])
  })
})
