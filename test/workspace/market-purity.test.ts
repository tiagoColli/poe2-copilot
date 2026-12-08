import { fileURLToPath } from 'node:url'
import { ESLint, Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, expect, test } from 'vitest'
import { marketPurity } from '../../eslint.config.js'

const linter = new Linter({ configType: 'flat' })
const root = fileURLToPath(new URL('../..', import.meta.url))

function lint(code: string, filename = 'packages/market/src/probe.ts') {
  return linter
    .verify(
      code,
      [
        { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } },
        marketPurity,
      ],
      { filename },
    )
    .map(message => message.ruleId ?? message.message)
}

describe('market purity block', () => {
  test.each([
    "import { fetchExchangeHour } from '@poe2/sources'",
    "import { createHttpClient } from '@poe2/core'",
    "import { x } from '../../sources/src/ggg.ts'",
    "import { x } from '@poe2/sources/testing'",
    "import { x } from '@poe2/db'",
    "import { x } from 'node:fs'",
    "import { request } from 'node:http'",
    "import { x } from 'undici'",
    "import { loadPins } from './test-pins.ts'",
    "export { loadPins } from './test-pins.ts'",
    "import { x } from './rates.test.ts'",
  ])(
    'refuses a value import from outside the package, test helpers included: %s',
    code => {
      expect(lint(code)).toEqual(['no-restricted-imports'])
    },
  )

  test.each([
    "import type { ExchangeOverview } from '@poe2/sources'",
    "import type { CurrencyRates } from '@poe2/core'",
    "import { x } from './rates.ts'",
    "import { x } from './ninja-core.ts'",
    'const at: Date = input.fetchedAt',
  ])('allows import type from @poe2/core and @poe2/sources: %s', code => {
    expect(lint(code)).toEqual([])
  })

  test('refuses an inline type import that still loads the package', () => {
    expect(lint("import { type X } from '@poe2/core'")).toEqual([
      '@typescript-eslint/no-import-type-side-effects',
    ])
  })

  test.each([
    ["fetch('x')", 'no-restricted-globals'],
    ['new Date()', 'no-restricted-globals'],
    ['process.env.X', 'no-restricted-globals'],
    ['Date.now()', ['no-restricted-globals', 'no-restricted-properties']],
    ['Math.random()', 'no-restricted-properties'],
    ["globalThis.fetch('x')", 'no-restricted-properties'],
    ["await import('./a.ts')", 'no-restricted-syntax'],
  ])(
    'refuses network, clock, randomness and dynamic import: %s',
    (code, rules) => {
      expect(lint(code).sort()).toEqual([rules].flat())
    },
  )

  test('an inline disable comment does not lift the block', () => {
    const code =
      "// eslint-disable-next-line no-restricted-imports\nimport { x } from '@poe2/db'"
    expect(lint(code)).toContain('no-restricted-imports')
  })

  test('leaves tests and pins alone', () => {
    const code = "import { x } from '@poe2/sources/testing'"
    expect(lint(code, 'packages/market/src/rates.test.ts')).toEqual([])
    expect(lint(code, 'packages/market/src/pins/entries.ts')).toEqual([])
  })

  test('the repo config applies the block to packages/market/src', async () => {
    const config = await new ESLint({ cwd: root }).calculateConfigForFile(
      'packages/market/src/rates.ts',
    )
    const block = marketPurity.rules?.['no-restricted-imports'] as unknown[]
    expect(config?.rules?.['no-restricted-imports']).toEqual([
      2,
      ...block.slice(1),
    ])
    expect(
      config?.rules?.['@typescript-eslint/no-import-type-side-effects'],
    ).toEqual([2])
    expect(config?.linterOptions.noInlineConfig).toBe(true)
  })
})
