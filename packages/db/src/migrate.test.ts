import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findRepoRoot } from '@poe2/core'
import { describe, expect, test } from 'vitest'
import { describeError, runMigrate } from './migrate.ts'

describe('runMigrate', () => {
  test('without DATABASE_URL prints the ConfigError and exits 1', async () => {
    const root = mkdtempSync(join(tmpdir(), 'poe2-migrate-'))
    const errors: string[] = []
    try {
      const code = await runMigrate({
        env: { NODE_ENV: 'test' },
        root,
        stderr: message => errors.push(message),
      })
      expect(code).toBe(1)
      expect(errors).toEqual(['DATABASE_URL is required to open the database'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('runMigrate with the shared env file', () => {
  test('refuses ENV_FILE=.env.shared and points to db:migrate:shared', async () => {
    const errors: string[] = []
    const code = await runMigrate({
      env: { ENV_FILE: '.env.shared' },
      root: '/does-not-exist',
      stderr: message => errors.push(message),
    })
    expect(code).toBe(1)
    expect(errors).toEqual([
      'ENV_FILE=.env.shared points at the shared database: use pnpm db:migrate:shared',
    ])
  })
})

describe('describeError', () => {
  const url = 'postgres://poe2:pw-mig-19@db.example:5432/poe2_dev'

  test('replaces DATABASE_URL in an error message with [REDACTED]', () => {
    const text = describeError(new Error(`cannot reach ${url}`), {
      DATABASE_URL: url,
    })
    expect(text).toBe('cannot reach [REDACTED]')
  })

  test('adds the scrubbed cause of a wrapped query error', () => {
    const error = new Error('Failed query: CREATE EXTENSION vector\nparams: ', {
      cause: new Error(`extension "vector" is not available at ${url}`),
    })
    expect(describeError(error, { DATABASE_URL: url })).toBe(
      'Failed query: CREATE EXTENSION vector\nparams: \n' +
        'extension "vector" is not available at [REDACTED]',
    )
  })

  test('names the error and its code when the message is empty', () => {
    const error = Object.assign(new AggregateError([], ''), {
      code: 'ECONNREFUSED',
    })
    expect(describeError(error, {})).toBe('AggregateError (ECONNREFUSED)')
  })
})

describe('migration call sites', () => {
  const root = findRepoRoot()
  if (root === undefined) throw new Error('repo root not found')
  const allowed = [
    'apps/server/src/chat/test-db.ts',
    'packages/db/src/chat/int-support.ts',
    'packages/db/src/index.ts',
    'packages/db/src/jobs-schema.ts',
    'packages/db/src/migrate-cli.ts',
    'packages/db/src/migrate-shared.ts',
    'packages/db/src/migrate.ts',
    'packages/db/src/testing.ts',
  ]

  test('only the migrate CLI and the test setup call the migrators', () => {
    const callers = globSync('{apps/*/src,packages/*/src,test}/**/*.ts', {
      cwd: root,
    })
      .map(file => file.replaceAll('\\', '/'))
      .filter(file => !file.endsWith('.test.ts'))
      .filter(file =>
        /\b(migrateDatabase|runMigrate|installJobSchema)\b|\/migrator['"]|\bmigrate:\s*true\b/.test(
          readFileSync(join(root, file), 'utf8'),
        ),
      )
      .sort()
    expect(callers).toEqual(allowed)
  })
})
