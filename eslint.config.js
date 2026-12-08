import js from '@eslint/js'
import prettier from 'eslint-config-prettier'
import { defineConfig, globalIgnores } from 'eslint/config'
import tseslint from 'typescript-eslint'

const NETWORK_MESSAGE =
  'Use createHttpClient from @poe2/core for network access.'
const SERVER_SIDE = [
  'createServer',
  'Server',
  'IncomingMessage',
  'ServerResponse',
  'STATUS_CODES',
  'METHODS',
]
const NETWORK_MODULES = {
  http: SERVER_SIDE,
  https: SERVER_SIDE,
  net: ['AddressInfo', 'isIP', 'isIPv4', 'isIPv6', 'Server', 'createServer'],
  http2: [],
  tls: [],
  dgram: [],
}

/** @param {string} name @param {string[]} allowImportNames */
function networkPath(name, allowImportNames) {
  return allowImportNames.length === 0
    ? { name, message: NETWORK_MESSAGE }
    : { name, allowImportNames, message: NETWORK_MESSAGE }
}

const NETWORK_PATHS = Object.entries(NETWORK_MODULES)
  .flatMap(([name, allowed]) => [
    networkPath(name, allowed),
    networkPath(`node:${name}`, allowed),
  ])
  .concat(networkPath('undici', []))
const NETWORK_PATTERNS = [{ group: ['undici/*'], message: NETWORK_MESSAGE }]

const TOOL_MESSAGE =
  'A tool never builds a client or a pool: use ctx.sources and ctx.db.'
const TOOL_PATHS = [
  { name: '@poe2/core', importNames: ['createHttpClient'] },
  {
    name: '@poe2/db',
    importNames: [
      'createDb',
      'createPool',
      'installJobSchema',
      'migrateDatabase',
    ],
  },
  { name: 'pg' },
  { name: 'pg-pool' },
  { name: 'pg-boss' },
  { name: 'module' },
  { name: 'node:module' },
  { name: 'drizzle-orm/node-postgres' },
  { name: '@poe2/sources/testing' },
  { name: '@poe2/db/testing' },
  { name: '@poe2/jobs', allowTypeImports: true },
].map(path => ({ ...path, message: TOOL_MESSAGE }))
const TOOL_JOBS_PATTERN = {
  group: ['@poe2/jobs/*', '**/jobs/src/**'],
  allowTypeImports: true,
  message: TOOL_MESSAGE,
}

const BACKFILL_MESSAGE =
  'Only the hand-run backfill script may use the backfill adapters.'
const BACKFILL_PATH = {
  name: '@poe2/sources/backfill',
  message: BACKFILL_MESSAGE,
}
const BACKFILL_PATTERN = {
  group: ['**/sources/src/backfill*', '**/sources/src/*-backfill*'],
  message: BACKFILL_MESSAGE,
}
const ITEM_TEXT_MESSAGE =
  'The item text parser is pure: import only from its own folder, no I/O, clock or randomness.'

const ITEM_COMPARE_MESSAGE =
  'The item comparison is pure: import only from its own folder and the item-text types, no I/O, clock or randomness.'

const PRICE_ESTIMATE_MESSAGE =
  'The price estimator is pure: import only from its own folder and the trade types, no I/O, clock or randomness.'

/**
 * @param {string} importRegex
 * @param {string} message
 * @returns {import("eslint").Linter.RulesRecord}
 */
function pureRules(importRegex, message) {
  return {
    'no-restricted-imports': [
      'error',
      { patterns: [{ regex: importRegex, message }] },
    ],
    'no-restricted-syntax': [
      'error',
      { selector: 'ImportExpression', message },
    ],
    'no-restricted-globals': [
      'error',
      { name: 'fetch', message: NETWORK_MESSAGE },
      { name: 'process', message },
      { name: 'require', message },
      { name: 'Date', message },
      { name: 'performance', message },
    ],
    'no-restricted-properties': [
      'error',
      ...['globalThis', 'global'].map(object => ({
        object,
        property: 'fetch',
        message: NETWORK_MESSAGE,
      })),
      { object: 'Date', property: 'now', message },
      { object: 'Math', property: 'random', message },
    ],
  }
}

const MARKET_MESSAGE =
  'The market package is pure: import only its own files and @poe2/core, @poe2/sources types; no I/O, clock or randomness.'

const MARKET_PACKAGES = '@poe2/(?:core|sources)'
const MARKET_FOREIGN_IMPORT = `^(?!\\./(?!test-)[\\w-]+\\.ts$|${MARKET_PACKAGES}$)`

/** @type {import("eslint").Linter.Config} */
export const marketPurity = {
  files: ['packages/market/src/**'],
  ignores: ['**/*.test.ts', '**/test-*.ts', 'packages/market/src/pins/**'],
  linterOptions: { noInlineConfig: true },
  plugins: { '@typescript-eslint': tseslint.plugin },
  rules: {
    ...pureRules(MARKET_FOREIGN_IMPORT, MARKET_MESSAGE),
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          {
            regex: MARKET_FOREIGN_IMPORT,
            message: MARKET_MESSAGE,
          },
          {
            regex: `^${MARKET_PACKAGES}$`,
            allowTypeImports: true,
            message: MARKET_MESSAGE,
          },
        ],
      },
    ],
    '@typescript-eslint/no-import-type-side-effects': 'error',
  },
}

const MODULE_PATHS = ['module', 'node:module'].map(name => ({
  name,
  message: BACKFILL_MESSAGE,
}))

export default defineConfig(
  globalIgnores([
    '**/dist/',
    '**/coverage/',
    'data/',
    '.claude/',
    'docs/',
    'reports/',
    'research/',
    'research_notes/',
    'tracker/',
  ]),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    ignores: ['packages/core/src/http/**', '**/*.test.ts', '**/test-*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: NETWORK_MESSAGE },
      ],
      'no-restricted-properties': [
        'error',
        ...['globalThis', 'global'].map(object => ({
          object,
          property: 'fetch',
          message: NETWORK_MESSAGE,
        })),
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: NETWORK_PATHS,
          patterns: NETWORK_PATTERNS,
        },
      ],
    },
  },
  {
    files: ['packages/tools/src/**'],
    ignores: ['**/*.test.ts', '**/test-*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...NETWORK_PATHS, ...TOOL_PATHS, BACKFILL_PATH],
          patterns: [
            ...NETWORK_PATTERNS,
            { group: ['pg/*'], message: TOOL_MESSAGE },
            TOOL_JOBS_PATTERN,
            BACKFILL_PATTERN,
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: 'ImportExpression', message: TOOL_MESSAGE },
      ],
    },
  },
  {
    files: ['packages/jobs/src/**'],
    ignores: ['**/*.test.ts', '**/test-*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...NETWORK_PATHS, BACKFILL_PATH, ...MODULE_PATHS],
          patterns: [...NETWORK_PATTERNS, BACKFILL_PATTERN],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: `ImportExpression[source.value='${BACKFILL_PATH.name}']`,
          message: BACKFILL_MESSAGE,
        },
        {
          selector: "ImportExpression[source.type!='Literal']",
          message: BACKFILL_MESSAGE,
        },
      ],
    },
  },
  {
    files: ['packages/core/src/item-text/**'],
    ignores: ['**/*.test.ts', '**/test-*.ts'],
    rules: pureRules('^(?!\\./)', ITEM_TEXT_MESSAGE),
  },
  {
    files: ['packages/core/src/item-compare/**'],
    ignores: ['**/*.test.ts', '**/test-*.ts'],
    rules: pureRules(
      '^(?!(?:\\./[\\w-]+\\.ts|\\.\\./item-text/types\\.ts)$)',
      ITEM_COMPARE_MESSAGE,
    ),
  },
  {
    files: ['packages/core/src/price-estimate/**'],
    ignores: ['**/*.test.ts', '**/test-*.ts'],
    rules: pureRules(
      '^(?!(?:\\./|\\.\\./trade/)[\\w-]+\\.ts$)',
      PRICE_ESTIMATE_MESSAGE,
    ),
  },
  marketPurity,
  {
    files: ['packages/tools/src/**', 'packages/jobs/src/**'],
    linterOptions: { noInlineConfig: true },
  },
  {
    files: [
      'packages/tools/src/**/*.test.ts',
      'packages/tools/src/**/test-*.ts',
      'packages/jobs/src/**/*.test.ts',
      'packages/jobs/src/**/test-*.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [BACKFILL_PATH], patterns: [BACKFILL_PATTERN] },
      ],
    },
  },
  prettier,
)
