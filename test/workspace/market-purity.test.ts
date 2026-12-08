import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, expect, test } from 'vitest'
import { marketPurity } from '../../eslint.config.js'

const linter = new Linter({ configType: 'flat' })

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
    "import { x } from 'undici'",
  ])(
    'refuses a value import from @poe2/sources or @poe2/core in packages/market/src: %s',
    code => {
      expect(lint(code)).toContain('no-restricted-imports')
    },
  )

  test.each([
    "import type { ExchangeOverview } from '@poe2/sources'",
    "import type { CurrencyRates } from '@poe2/core'",
    "import { x } from './rates.ts'",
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
    "fetch('x')",
    'new Date()',
    'process.env.X',
    "await import('./a.ts')",
  ])(
    'refuses node:http, node:fs, fetch, Date, process and dynamic import: %s',
    code => {
      expect(lint(code).length).toBeGreaterThan(0)
    },
  )

  test('leaves tests and pins alone', () => {
    const code = "import { x } from '@poe2/sources/testing'"
    expect(lint(code, 'packages/market/src/rates.test.ts')).toEqual([])
    expect(lint(code, 'packages/market/src/pins/entries.ts')).toEqual([])
  })
})
