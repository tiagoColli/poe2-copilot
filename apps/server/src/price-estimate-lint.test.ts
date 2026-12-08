import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { findRepoRoot } from '@poe2/core'
import { ESLint } from 'eslint'
import { describe, expect, test } from 'vitest'

const root = findRepoRoot() ?? ''
const eslint = new ESLint({ cwd: root })

const ESTIMATOR_FILE = 'packages/core/src/price-estimate/options.ts'
const ESTIMATOR_TEST_FILE = 'packages/core/src/price-estimate/options.test.ts'
const ESTIMATOR_CASES_FILE = 'packages/core/src/price-estimate/test-cases.ts'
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

const NODE_FS =
  "import { readFileSync } from 'node:fs'\nexport const r = readFileSync"

const forbiddenImports = [
  ['node:fs', NODE_FS],
  [
    '@poe2/core',
    "import { createLogger } from '@poe2/core'\nexport const l = createLogger",
  ],
  ['zod', "import { z } from 'zod'\nexport const s = z.string()"],
  [
    '../config.ts',
    "import { loadConfig } from '../config.ts'\nexport const c = loadConfig",
  ],
  [
    '../item-text/index.ts',
    "import { parseItemText } from '../item-text/index.ts'\nexport const p = parseItemText",
  ],
  [
    './../config.ts',
    "import { loadConfig } from './../config.ts'\nexport const c = loadConfig",
  ],
  [
    '../trade/../config.ts',
    "import { loadConfig } from '../trade/../config.ts'\nexport const c = loadConfig",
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

describe('price estimator purity lint', () => {
  test('the probed files exist', () => {
    for (const file of [
      ESTIMATOR_FILE,
      ESTIMATOR_TEST_FILE,
      ESTIMATOR_CASES_FILE,
      NETWORK_FILE,
    ]) {
      expect(existsSync(join(root, file)), file).toBe(true)
    }
  })

  test.each(forbiddenImports)(
    'the estimator cannot import %s',
    async (_name, text) => {
      expect(
        await reported(ESTIMATOR_FILE, text, 'no-restricted-imports'),
      ).toBe(1)
    },
    TIMEOUT,
  )

  test.each(forbiddenCalls)(
    'the estimator cannot use %s',
    async (_name, text, rule) => {
      expect(await reported(ESTIMATOR_FILE, text, rule)).toBe(1)
    },
    TIMEOUT,
  )

  test.each([
    "import { toExalted } from './convert.ts'\nexport const c = toExalted",
    "import type { Listing } from '../trade/index.ts'\nexport type L = Listing",
    "import type { Listing } from '../trade/listing.ts'\nexport type L = Listing",
  ])(
    'the estimator may import its own modules and the trade types: %s',
    async text => {
      expect(
        await reported(ESTIMATOR_FILE, text, 'no-restricted-imports'),
      ).toBe(0)
    },
    TIMEOUT,
  )

  test(
    'Date as a type is allowed',
    async () => {
      expect(
        await reported(
          ESTIMATOR_FILE,
          'export const t = (d: Date) => d.getTime()',
          'no-restricted-globals',
        ),
      ).toBe(0)
    },
    TIMEOUT,
  )

  test(
    'a test file of the estimator may read files',
    async () => {
      expect(
        await reported(ESTIMATOR_TEST_FILE, NODE_FS, 'no-restricted-imports'),
      ).toBe(0)
    },
    TIMEOUT,
  )

  test(
    'the shared cases module may read files',
    async () => {
      expect(
        await reported(ESTIMATOR_CASES_FILE, NODE_FS, 'no-restricted-imports'),
      ).toBe(0)
    },
    TIMEOUT,
  )

  test(
    'the network rule still applies outside the estimator',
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
