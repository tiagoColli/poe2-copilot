import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { findRepoRoot } from '@poe2/core'
import { ESLint } from 'eslint'
import { describe, expect, test } from 'vitest'

const root = findRepoRoot() ?? ''
const eslint = new ESLint({ cwd: root })

const TOOL_FILE = 'packages/tools/src/ping.ts'
const TIMEOUT = 60_000

/**
 * How often `no-restricted-imports` fires on `text` linted as `filePath`.
 * Throws on a fatal message: with the project service a path that is not on
 * disk fails to parse and no rule runs, which would read as "not reported".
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

function restrictedImports(filePath: string, text: string): Promise<number> {
  return reported(filePath, text, 'no-restricted-imports')
}

const dynamicImports = [
  "export const pg = await import('pg')",
  "export const net = () => import('node:net')",
].join('\n')

const forbidden = [
  ['createHttpClient', "import { createHttpClient } from '@poe2/core'"],
  ['createDb', "import { createDb } from '@poe2/db'"],
  ['createPool', "import { createPool } from '@poe2/db'"],
  ['migrateDatabase', "import { migrateDatabase } from '@poe2/db'"],
  ['pg (default)', "import pg from 'pg'"],
  ['Pool from pg', "import { Pool } from 'pg'"],
  ['a pg sub-path', "import Pool from 'pg/lib/client'"],
  [
    'drizzle’s pg driver',
    "import { drizzle } from 'drizzle-orm/node-postgres'",
  ],
  ['pg-pool', "import Pool from 'pg-pool'"],
  ['installJobSchema', "import { installJobSchema } from '@poe2/db'"],
  ['pg-boss', "import { PgBoss } from 'pg-boss'"],
  ['createRequire', "import { createRequire } from 'node:module'"],
  ['replayClient', "import { replayClient } from '@poe2/sources/testing'"],
  ['createTestDb', "import { createTestDb } from '@poe2/db/testing'"],
] as const

const everyForbidden = forbidden.map(([, line]) => line).join('\n')

describe('tools lint', () => {
  test('the probed files exist', () => {
    for (const file of [
      TOOL_FILE,
      'packages/tools/src/ping.test.ts',
      'packages/tools/src/test-context.ts',
      'apps/server/src/runtime.ts',
      'packages/jobs/src/noop.ts',
    ]) {
      expect(existsSync(join(root, file)), file).toBe(true)
    }
  })

  test(
    'a probe at a path that is not on disk fails the helper',
    async () => {
      await expect(
        restrictedImports('packages/tools/src/not-on-disk.ts', everyForbidden),
      ).rejects.toThrow(/did not parse.*was not found by the project service/)
    },
    TIMEOUT,
  )

  test.each(forbidden)(
    'a tool file cannot import %s',
    async (_name, line) => {
      expect(await restrictedImports(TOOL_FILE, line)).toBe(1)
    },
    TIMEOUT,
  )

  test.each([
    ['@poe2/jobs', "import { createJobControl } from '@poe2/jobs'"],
    [
      'a @poe2/jobs sub-path',
      "import { testJobRuntime } from '@poe2/jobs/testing'",
    ],
    [
      'the jobs source by relative path',
      "import { createJobControl } from '../../jobs/src/control.ts'",
    ],
  ])(
    'a value import of %s in a tool is refused',
    async (_name, line) => {
      expect(await restrictedImports(TOOL_FILE, line)).toBe(1)
    },
    TIMEOUT,
  )

  test(
    'a type import of @poe2/jobs in a tool is allowed',
    async () => {
      expect(
        await restrictedImports(
          TOOL_FILE,
          "import type { JobControl } from '@poe2/jobs'\nimport { type StartIssue } from '@poe2/jobs'",
        ),
      ).toBe(0)
    },
    TIMEOUT,
  )

  test(
    'a namespace import and a renamed import are reported',
    async () => {
      expect(
        await restrictedImports(
          TOOL_FILE,
          "import * as core from '@poe2/core'",
        ),
      ).toBe(1)
      expect(
        await restrictedImports(
          TOOL_FILE,
          "import { createPool as p } from '@poe2/db'",
        ),
      ).toBe(1)
    },
    TIMEOUT,
  )

  test(
    'a tool file cannot load a module with import()',
    async () => {
      expect(
        await reported(TOOL_FILE, dynamicImports, 'no-restricted-syntax'),
      ).toBe(2)
    },
    TIMEOUT,
  )

  test.each([
    'packages/tools/src/ping.test.ts',
    'packages/tools/src/test-context.ts',
    'apps/server/src/runtime.ts',
  ])(
    'import() is allowed outside tool files: %s',
    async file => {
      expect(await reported(file, dynamicImports, 'no-restricted-syntax')).toBe(
        0,
      )
    },
    TIMEOUT,
  )

  test(
    'the network rule still applies to tool files',
    async () => {
      const [result] = await eslint.lintText(
        "import { request } from 'undici'\nimport { Pool } from 'undici/types/pool'\nimport { connect } from 'node:net'\nexport const x = [request, Pool, connect, fetch('https://x')]",
        { filePath: join(root, TOOL_FILE) },
      )
      const rules = (result?.messages ?? []).map(message => message.ruleId)
      expect(
        rules.filter(rule => rule === 'no-restricted-imports'),
      ).toHaveLength(3)
      expect(rules).toContain('no-restricted-globals')
    },
    TIMEOUT,
  )

  test.each([
    'packages/tools/src/ping.test.ts',
    'packages/tools/src/test-context.ts',
  ])(
    'the test file %s in tools may import them',
    async file => {
      expect(await restrictedImports(file, everyForbidden)).toBe(0)
    },
    TIMEOUT,
  )

  test(
    'a tool can still use the database type, query helpers and core helpers',
    async () => {
      const allowed = [
        "import { scrubUrl } from '@poe2/core'",
        "import type { Db } from '@poe2/db'",
        "import { httpCache } from '@poe2/db'",
        "import { eq } from 'drizzle-orm'",
        "import { poeNinja } from '@poe2/sources'",
      ].join('\n')
      expect(await restrictedImports(TOOL_FILE, allowed)).toBe(0)
    },
    TIMEOUT,
  )

  test.each([
    ['apps/server/src/runtime.ts', everyForbidden],
    [
      'packages/jobs/src/noop.ts',
      forbidden
        .filter(([name]) => name !== 'createRequire')
        .map(([, line]) => line)
        .join('\n'),
    ],
  ])(
    'the rule is for tools only: %s may import them',
    async (file, text) => {
      expect(await restrictedImports(file, text)).toBe(0)
    },
    TIMEOUT,
  )

  const JOB_FILE = 'packages/jobs/src/noop.ts'
  const staticBackfill =
    "import { backfillAdapters } from '@poe2/sources/backfill'\nexport const a = backfillAdapters"
  const dynamicBackfill =
    "export const load = () => import('@poe2/sources/backfill')"

  test.each([TOOL_FILE, JOB_FILE])(
    'a tool or a job may not import @poe2/sources/backfill: %s',
    async file => {
      expect(await restrictedImports(file, staticBackfill)).toBe(1)
      expect(
        await reported(file, dynamicBackfill, 'no-restricted-syntax'),
      ).toBe(1)
    },
    TIMEOUT,
  )

  test(
    'the server app may import @poe2/sources/backfill',
    async () => {
      const file = 'apps/server/src/runtime.ts'
      expect(await restrictedImports(file, staticBackfill)).toBe(0)
      expect(
        await reported(file, dynamicBackfill, 'no-restricted-syntax'),
      ).toBe(0)
    },
    TIMEOUT,
  )

  test.each([
    [TOOL_FILE, '../../sources/src/backfill.ts'],
    [TOOL_FILE, '../../sources/src/poe-ninja-backfill.ts'],
    [JOB_FILE, '../../sources/src/backfill.ts'],
    [JOB_FILE, '../../sources/src/poe2scout-backfill.ts'],
  ])(
    '%s may not reach the backfill adapters by a relative path %s',
    async (file, path) => {
      expect(
        await restrictedImports(
          file,
          `import * as backfill from '${path}'\nexport const b = backfill`,
        ),
      ).toBe(1)
    },
    TIMEOUT,
  )

  test(
    'a job may not load a module by a computed name',
    async () => {
      expect(
        await reported(
          JOB_FILE,
          "export const load = (m: string) => import('@poe2/sources/' + m)",
          'no-restricted-syntax',
        ),
      ).toBe(1)
    },
    TIMEOUT,
  )

  test(
    'a job may not build a require',
    async () => {
      expect(
        await restrictedImports(
          JOB_FILE,
          "import { createRequire } from 'node:module'\nexport const r = createRequire",
        ),
      ).toBe(1)
    },
    TIMEOUT,
  )

  test.each([TOOL_FILE, JOB_FILE])(
    'an inline eslint comment does not turn the rule off in %s',
    async file => {
      expect(
        await restrictedImports(
          file,
          `// eslint-disable-next-line no-restricted-imports\n${staticBackfill}`,
        ),
      ).toBe(1)
    },
    TIMEOUT,
  )

  test.each([
    'packages/tools/src/ping.test.ts',
    'packages/tools/src/test-context.ts',
    'packages/jobs/src/noop.test.ts',
    'packages/jobs/src/test-context.ts',
  ])(
    'the test file %s may not import @poe2/sources/backfill either',
    async file => {
      expect(await restrictedImports(file, staticBackfill)).toBe(1)
    },
    TIMEOUT,
  )

  test(
    'a job may still load other modules with import()',
    async () => {
      expect(
        await reported(JOB_FILE, dynamicImports, 'no-restricted-syntax'),
      ).toBe(0)
    },
    TIMEOUT,
  )

  test(
    'the network rule still applies to job files',
    async () => {
      const [result] = await eslint.lintText(
        "import { request } from 'undici'\nimport { Pool } from 'undici/types/pool'\nimport { connect } from 'node:net'\nexport const x = [request, Pool, connect]",
        { filePath: join(root, JOB_FILE) },
      )
      const rules = (result?.messages ?? []).map(message => message.ruleId)
      expect(
        rules.filter(rule => rule === 'no-restricted-imports'),
      ).toHaveLength(3)
    },
    TIMEOUT,
  )
})
