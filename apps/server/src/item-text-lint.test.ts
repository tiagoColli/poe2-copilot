import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { findRepoRoot } from '@poe2/core'
import { ESLint } from 'eslint'
import { describe, expect, test } from 'vitest'

const root = findRepoRoot() ?? ''
const eslint = new ESLint({ cwd: root })

const PARSER_FILE = 'packages/core/src/item-text/parse.ts'
const PARSER_TEST_FILE = 'packages/core/src/item-text/index.test.ts'
const PARSER_TEST_HELPER = 'packages/core/src/item-text/test-fixtures.ts'
const NETWORK_FILE = 'packages/core/src/config.ts'
const TIMEOUT = 60_000

/**
 * How often `ruleId` fires on `text` linted as `filePath`. Throws on a fatal
 * message: with the project service a path that is not on disk fails to parse
 * and no rule runs, which would read as "not reported".
 */
async function reported(
  filePath: string,
  text: string,
  ruleId: string,
): Promise<number> {
  const [result] = await eslint.lintText(text, {
    filePath: join(root, filePath),
  })
  const messages = result?.messages ?? []
  const fatal = messages.find(message => message.fatal === true)
  if (fatal !== undefined) {
    throw new Error(`lint probe ${filePath} did not parse: ${fatal.message}`)
  }
  return messages.filter(message => message.ruleId === ruleId).length
}

const forbiddenImports = [
  [
    'node:fs',
    "import { readFileSync } from 'node:fs'\nexport const r = readFileSync",
  ],
  ['fs', "import { readFileSync } from 'fs'\nexport const r = readFileSync"],
  [
    '@poe2/core',
    "import { createLogger } from '@poe2/core'\nexport const l = createLogger",
  ],
  ['zod', "import { z } from 'zod'\nexport const s = z.string()"],
  [
    '../config.ts',
    "import { loadConfig } from '../config.ts'\nexport const c = loadConfig",
  ],
] as const

const forbiddenCalls = [
  [
    'import()',
    "export const m = await import('./x.ts')",
    'no-restricted-syntax',
  ],
  ['fetch', "export const f = fetch('https://x')", 'no-restricted-globals'],
  [
    'globalThis.fetch',
    "export const f = globalThis.fetch('https://x')",
    'no-restricted-properties',
  ],
  [
    'global.fetch',
    "export const f = global.fetch('https://x')",
    'no-restricted-properties',
  ],
  ['process.env', 'export const e = process.env.X', 'no-restricted-globals'],
  ['require', "export const r = require('node:fs')", 'no-restricted-globals'],
  ['Date.now', 'export const t = Date.now()', 'no-restricted-properties'],
  ['new Date()', 'export const d = new Date()', 'no-restricted-globals'],
  [
    'performance.now',
    'export const t = performance.now()',
    'no-restricted-globals',
  ],
  ['Math.random', 'export const n = Math.random()', 'no-restricted-properties'],
] as const

describe('item text purity lint', () => {
  test('the probed files exist', () => {
    for (const file of [
      PARSER_FILE,
      PARSER_TEST_FILE,
      PARSER_TEST_HELPER,
      NETWORK_FILE,
    ]) {
      expect(existsSync(join(root, file)), file).toBe(true)
    }
  })

  test.each(forbiddenImports)(
    'the parser cannot import %s',
    async (_name, text) => {
      expect(await reported(PARSER_FILE, text, 'no-restricted-imports')).toBe(1)
    },
    TIMEOUT,
  )

  test.each(forbiddenCalls)(
    'the parser cannot use %s',
    async (_name, text, rule) => {
      expect(await reported(PARSER_FILE, text, rule)).toBe(1)
    },
    TIMEOUT,
  )

  test(
    'the parser may import its own modules',
    async () => {
      expect(
        await reported(
          PARSER_FILE,
          "import { splitSections } from './sections.ts'\nexport const s = splitSections",
          'no-restricted-imports',
        ),
      ).toBe(0)
    },
    TIMEOUT,
  )

  test.each([PARSER_TEST_FILE, PARSER_TEST_HELPER])(
    'a test file of the parser may read files: %s',
    async file => {
      expect(
        await reported(file, forbiddenImports[0][1], 'no-restricted-imports'),
      ).toBe(0)
    },
    TIMEOUT,
  )

  test(
    'the network rule still applies outside the parser',
    async () => {
      expect(
        await reported(
          NETWORK_FILE,
          "export const f = fetch('https://x')",
          'no-restricted-globals',
        ),
      ).toBe(1)
    },
    TIMEOUT,
  )
})
