import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConfigError } from '@poe2/core'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import {
  assertTestDatabase,
  createTestDb,
  prepareTestDatabase,
} from './testing.ts'

const server = 'postgres://u:pw-guard-12@127.0.0.1:1'

describe('assertTestDatabase', () => {
  test.each([`${server}/poe2_test`, `${server}/poe2_test?sslmode=disable`])(
    'accepts %s',
    url => {
      expect(() => {
        assertTestDatabase(url)
      }).not.toThrow()
    },
  )

  test('assertTestDatabase rejects a database not ending in _test', () => {
    expect(() => {
      assertTestDatabase(`${server}/poe2_dev`)
    }).toThrow(
      new ConfigError(
        'Refusing to use database "poe2_dev" for tests: its name must end in _test',
      ),
    )
  })

  test.each(['', 'test', 'poe2_testing'])('rejects database "%s"', name => {
    expect(() => {
      assertTestDatabase(`${server}/${name}`)
    }).toThrow(ConfigError)
  })

  test('rejects a malformed URL with a ConfigError that never echoes it', () => {
    expect(() => {
      assertTestDatabase('postgres://u:pw-bad-44@h:abc/poe2_test')
    }).toThrow(new ConfigError('TEST_DATABASE_URL is not a valid URL'))
  })

  test('never echoes the URL', () => {
    expect(() => {
      assertTestDatabase(`${server}/poe2_dev`)
    }).toThrow(
      expect.objectContaining({
        message: expect.not.stringContaining('pw-guard-12') as string,
      }),
    )
  })
})

describe('createTestDb', () => {
  test('refuses a non-test database before opening a pool', () => {
    expect(() =>
      createTestDb({ TEST_DATABASE_URL: `${server}/poe2_dev` }),
    ).toThrow(ConfigError)
  })
})

describe('prepareTestDatabase', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'poe2-db-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  test('prepareTestDatabase without TEST_DATABASE_URL throws a ConfigError naming it', async () => {
    await expect(prepareTestDatabase({}, root)).rejects.toThrow(
      new ConfigError('TEST_DATABASE_URL is required to open the database'),
    )
  })

  test('prepareTestDatabase refuses poe2_dev before connecting', async () => {
    await expect(
      prepareTestDatabase({ TEST_DATABASE_URL: `${server}/poe2_dev` }, root),
    ).rejects.toThrow(/Refusing to use database "poe2_dev"/)
  })
})
