import js from '@eslint/js'
import prettier from 'eslint-config-prettier'
import reactHooks from 'eslint-plugin-react-hooks'
import { defineConfig, globalIgnores } from 'eslint/config'
import tseslint from 'typescript-eslint'
import {
  BANNED_AI_EXPORTS,
  BANNED_MODEL_MODULES,
} from './packages/model/src/banned.ts'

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

const MODEL_MESSAGE =
  'Model calls go through @poe2/model, which records them: use its client.'
/** Spread into every block that sets `no-restricted-imports`: flat config replaces a rule's options. */
const MODEL_PATHS = [
  { name: 'ai', importNames: [...BANNED_AI_EXPORTS], allowTypeImports: true },
  ...BANNED_MODEL_MODULES.map(name => ({ name })),
].map(path => ({ ...path, message: MODEL_MESSAGE }))
/** Spread into every block that sets `no-restricted-syntax`. */
const MODEL_SYNTAX = ['ai', ...BANNED_MODEL_MODULES].map(name => ({
  selector: `ImportExpression[source.value='${name}']`,
  message: MODEL_MESSAGE,
}))

const WEB_LOGIC_MESSAGE =
  'Presentation components take props: routing, data hooks and the API client live outside chat/ui and markdown.'
/** Spread into the web presentation block: flat config replaces a rule's options. */
const WEB_LOGIC_PATHS = [
  '@tanstack/react-router',
  '@tanstack/react-query',
  '@ai-sdk/react',
].map(name => ({ name, message: WEB_LOGIC_MESSAGE }))
/** The browser bundle holds no server code: only @poe2/shapes crosses over. */
const WEB_SERVER_PATHS = ['@poe2/tools', '@poe2/core', '@poe2/db'].map(
  name => ({
    name,
    message: 'The browser imports only @poe2/shapes from the workspace.',
  }),
)
const WEB_SERVER_PATTERNS = [
  {
    group: ['@poe2/tools/*', '@poe2/core/*', '@poe2/db/*'],
    message: 'The browser imports only @poe2/shapes from the workspace.',
  },
]
const WEB_LOGIC_PATTERNS = [
  {
    group: ['**/api/**', '@/api/**', '@tanstack/*'],
    message: WEB_LOGIC_MESSAGE,
  },
]

const CHAT_DATA_MESSAGE =
  'User-owned tables are reached through createUserData (@poe2/db/chat); the admin and system modules only from their allow-listed files.'
const CHAT_ADMIN_PATH = { name: '@poe2/db/admin', message: CHAT_DATA_MESSAGE }
const CHAT_SYSTEM_PATH = { name: '@poe2/db/system', message: CHAT_DATA_MESSAGE }
/** The exception modules: banned unless a file is allow-listed below. */
const CHAT_EXCEPTION_PATHS = [CHAT_ADMIN_PATH, CHAT_SYSTEM_PATH]
/** Every user-owned table export. A new owned table is added here and to chat-data-lint.test.ts. */
const OWNED_TABLE_EXPORTS = [
  'conversations',
  'messages',
  'toolCalls',
  'modelCalls',
  'messageFeedback',
  'pastedItems',
  'conversationSummaries',
  'userMemory',
  'memoryReviews',
  'messageReports',
]
/** Spread into every block that sets `no-restricted-imports`: flat config replaces a rule's options. */
const CHAT_DATA_PATTERNS = [
  {
    group: [
      '**/schema/conversations*',
      '**/schema/tool-calls*',
      '**/schema/model-calls*',
      '**/schema/message-feedback*',
      '**/schema/pasted-items*',
      '**/schema/conversation-summaries*',
      '**/schema/user-memory*',
      '**/schema/memory-reviews*',
      '**/schema/message-reports*',
    ],
    message: CHAT_DATA_MESSAGE,
  },
  {
    group: ['**/schema/index.ts', '**/schema'],
    importNames: OWNED_TABLE_EXPORTS,
    message: CHAT_DATA_MESSAGE,
  },
]

/** A relative path to the exception modules is as banned as the package name. */
const CHAT_ADMIN_PATTERNS = [
  { group: ['**/db/src/chat/admin*'], message: CHAT_DATA_MESSAGE },
]
const CHAT_EXCEPTION_PATTERNS = [
  ...CHAT_ADMIN_PATTERNS,
  { group: ['**/db/src/chat/system*'], message: CHAT_DATA_MESSAGE },
]
/** `no-restricted-imports` does not see `import()`: the same bans as selectors. */
const OWNED_SCHEMA_IMPORT =
  '/schema.(index|conversations|tool-calls|model-calls|message-feedback|pasted-items|conversation-summaries|user-memory|memory-reviews|message-reports)/'
const CHAT_ADMIN_SYNTAX = [
  {
    selector: 'ImportExpression[source.value=/^@poe2.db.admin/]',
    message: CHAT_DATA_MESSAGE,
  },
  {
    selector: `ImportExpression[source.value=${OWNED_SCHEMA_IMPORT}]`,
    message: CHAT_DATA_MESSAGE,
  },
]
const CHAT_SYNTAX = [
  ...CHAT_ADMIN_SYNTAX,
  {
    selector: 'ImportExpression[source.value=/^@poe2.db.system/]',
    message: CHAT_DATA_MESSAGE,
  },
]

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
    'apps/web/src/routeTree.gen.ts',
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
    ignores: ['packages/model/src/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...MODEL_PATHS, ...CHAT_EXCEPTION_PATHS],
          patterns: [...CHAT_DATA_PATTERNS, ...CHAT_EXCEPTION_PATTERNS],
        },
      ],
      'no-restricted-syntax': ['error', ...MODEL_SYNTAX, ...CHAT_SYNTAX],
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
          paths: [...NETWORK_PATHS, ...MODEL_PATHS, ...CHAT_EXCEPTION_PATHS],
          patterns: [
            ...NETWORK_PATTERNS,
            ...CHAT_DATA_PATTERNS,
            ...CHAT_EXCEPTION_PATTERNS,
          ],
        },
      ],
    },
  },
  {
    files: ['packages/model/src/**'],
    ignores: ['**/*.test.ts', '**/test-*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...NETWORK_PATHS, ...CHAT_EXCEPTION_PATHS],
          patterns: [
            ...NETWORK_PATTERNS,
            ...CHAT_DATA_PATTERNS,
            ...CHAT_EXCEPTION_PATTERNS,
          ],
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
          paths: [
            ...NETWORK_PATHS,
            ...TOOL_PATHS,
            BACKFILL_PATH,
            ...MODEL_PATHS,
            ...CHAT_EXCEPTION_PATHS,
          ],
          patterns: [
            ...NETWORK_PATTERNS,
            ...CHAT_DATA_PATTERNS,
            ...CHAT_EXCEPTION_PATTERNS,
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
          paths: [
            ...NETWORK_PATHS,
            BACKFILL_PATH,
            ...MODULE_PATHS,
            ...MODEL_PATHS,
            CHAT_ADMIN_PATH,
          ],
          patterns: [
            ...NETWORK_PATTERNS,
            BACKFILL_PATTERN,
            ...CHAT_DATA_PATTERNS,
            ...CHAT_ADMIN_PATTERNS,
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        ...MODEL_SYNTAX,
        ...CHAT_ADMIN_SYNTAX,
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
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [BACKFILL_PATH, ...MODEL_PATHS, ...CHAT_EXCEPTION_PATHS],
          patterns: [
            BACKFILL_PATTERN,
            ...CHAT_DATA_PATTERNS,
            ...CHAT_EXCEPTION_PATTERNS,
          ],
        },
      ],
    },
  },
  {
    files: ['packages/jobs/src/**/*.test.ts', 'packages/jobs/src/**/test-*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [BACKFILL_PATH, ...MODEL_PATHS, CHAT_ADMIN_PATH],
          patterns: [
            BACKFILL_PATTERN,
            ...CHAT_DATA_PATTERNS,
            ...CHAT_ADMIN_PATTERNS,
          ],
        },
      ],
    },
  },
  {
    // The system module: the worker and the chat entry point at startup.
    files: ['apps/server/src/worker*.ts', 'apps/server/src/start*.ts'],
    ignores: ['**/*.test.ts', '**/test-*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...NETWORK_PATHS, ...MODEL_PATHS, CHAT_ADMIN_PATH],
          patterns: [
            ...NETWORK_PATTERNS,
            ...CHAT_DATA_PATTERNS,
            ...CHAT_ADMIN_PATTERNS,
          ],
        },
      ],
      'no-restricted-syntax': ['error', ...MODEL_SYNTAX, ...CHAT_ADMIN_SYNTAX],
    },
  },
  {
    files: [
      'apps/server/src/worker*.test.ts',
      'apps/server/src/start*.test.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...MODEL_PATHS, CHAT_ADMIN_PATH],
          patterns: [...CHAT_DATA_PATTERNS, ...CHAT_ADMIN_PATTERNS],
        },
      ],
    },
  },
  {
    // The data layer itself: it owns the schema modules of the user tables.
    files: [
      'packages/db/src/chat/**',
      'packages/db/src/schema/**',
      'packages/db/src/client.ts',
      'packages/db/src/transaction.ts',
    ],
    ignores: ['**/*.test.ts', '**/test-*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...NETWORK_PATHS, ...MODEL_PATHS, ...CHAT_EXCEPTION_PATHS],
          patterns: NETWORK_PATTERNS,
        },
      ],
    },
  },
  {
    files: [
      'packages/db/src/chat/**/*.test.ts',
      'packages/db/src/schema/**/*.test.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [...MODEL_PATHS, ...CHAT_EXCEPTION_PATHS] },
      ],
    },
  },
  {
    files: ['packages/*/src/**/*.ts', 'apps/*/src/**/*.ts'],
    ignores: [
      // This test needs a disable for an unrelated rule.
      'apps/server/src/fallback-store.test.ts',
    ],
    linterOptions: { noInlineConfig: true },
  },
  {
    // `safeValidateUIMessages` is not a model call: the chat's parts validator loads `ai` lazily.
    files: ['packages/db/src/chat/parts.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    // The browser needs `fetch`; the import restrictions above still apply.
    files: ['apps/web/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-globals': 'off',
      'no-restricted-properties': 'off',
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ...reactHooks.configs.flat.recommended,
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...NETWORK_PATHS,
            ...MODEL_PATHS,
            ...CHAT_EXCEPTION_PATHS,
            ...WEB_SERVER_PATHS,
          ],
          patterns: [
            ...NETWORK_PATTERNS,
            ...CHAT_DATA_PATTERNS,
            ...CHAT_EXCEPTION_PATTERNS,
            ...WEB_SERVER_PATTERNS,
          ],
        },
      ],
    },
  },
  {
    // Presentation takes props: no router, no data hooks, no calls to the API.
    files: [
      'apps/web/src/chat/ui/**/*.{ts,tsx}',
      'apps/web/src/markdown/**/*.{ts,tsx}',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...NETWORK_PATHS,
            ...MODEL_PATHS,
            ...CHAT_EXCEPTION_PATHS,
            ...WEB_SERVER_PATHS,
            ...WEB_LOGIC_PATHS,
          ],
          patterns: [
            ...NETWORK_PATTERNS,
            ...CHAT_DATA_PATTERNS,
            ...CHAT_EXCEPTION_PATTERNS,
            ...WEB_SERVER_PATTERNS,
            ...WEB_LOGIC_PATTERNS,
          ],
        },
      ],
    },
  },
  prettier,
)
