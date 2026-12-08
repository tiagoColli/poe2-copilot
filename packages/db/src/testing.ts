import {
  ConfigError,
  findRepoRoot,
  loadDatabaseConfig,
  loadEnvFile,
  type Config,
} from '@poe2/core'
import pg from 'pg'
import { createDb, requireUrl, type Db, type DbHandle } from './client.ts'
import { migrateDatabase, type MigrateResult } from './migrate.ts'

declare module 'vitest' {
  export interface ProvidedContext {
    testDatabasePrepared: boolean
    testJobSchemaVersion: number | null
  }
}

export class Rollback extends Error {
  override name = 'Rollback'
}

export async function withRollback<T>(
  db: Db,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  let result: T | undefined
  try {
    await db.transaction(async tx => {
      result = await fn(tx)
      throw new Rollback()
    })
  } catch (error) {
    if (!(error instanceof Rollback)) throw error
  }
  return result as T
}

/**
 * A rollback transaction for tests that write poe2 league rows. Test files
 * run in parallel on one database, and two open transactions inserting the
 * same league names in a different order deadlock on the unique index, so
 * each one waits for the others here first.
 */
export async function withLeaguesRollback<T>(
  db: Db,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return withRollback(db, async tx => {
    await tx.execute("select pg_advisory_xact_lock(hashtext('leagues'))")
    return fn(tx)
  })
}

/**
 * A rollback transaction for tests that write game version rows before
 * calling `setGameVersion`. `setGameVersion` takes the game_versions lock
 * after such a write, and another file holding that lock while it writes the
 * same version deadlocks with it, so each one takes the lock first here.
 */
export async function withGameVersionsRollback<T>(
  db: Db,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return withRollback(db, async tx => {
    await tx.execute("select pg_advisory_xact_lock(hashtext('game_versions'))")
    return fn(tx)
  })
}

function parseUrl(url: string): URL {
  const parsed = URL.parse(url)
  if (parsed === null) {
    throw new ConfigError('TEST_DATABASE_URL is not a valid URL')
  }
  return parsed
}

function databaseName(url: string): string {
  return decodeURIComponent(parseUrl(url).pathname.slice(1))
}

export function assertTestDatabase(url: string): void {
  const name = databaseName(url)
  if (!name.endsWith('_test')) {
    throw new ConfigError(
      `Refusing to use database "${name}" for tests: its name must end in _test`,
    )
  }
}

export function createTestDb(
  config: Pick<Config, 'TEST_DATABASE_URL'>,
): DbHandle {
  const url = requireUrl(config.TEST_DATABASE_URL, 'TEST_DATABASE_URL')
  assertTestDatabase(url)
  return createDb(url, { key: 'TEST_DATABASE_URL' })
}

async function ensureDatabase(url: string): Promise<void> {
  const name = databaseName(url)
  const maintenance = parseUrl(url)
  maintenance.pathname = '/postgres'
  const client = new pg.Client({ connectionString: maintenance.href })
  try {
    await client.connect()
    const { rowCount } = await client.query(
      'select 1 from pg_database where datname = $1',
      [name],
    )
    if (rowCount === 0) {
      await client.query(
        `CREATE DATABASE ${client.escapeIdentifier(name)} TEMPLATE template0`,
      )
    }
  } finally {
    await client.end()
  }
}

export async function prepareTestDatabase(
  env: Record<string, string | undefined>,
  root: string | undefined = findRepoRoot(),
): Promise<MigrateResult> {
  loadEnvFile(env, root)
  const url = requireUrl(
    loadDatabaseConfig(env).TEST_DATABASE_URL,
    'TEST_DATABASE_URL',
  )
  assertTestDatabase(url)
  await ensureDatabase(url)
  return migrateDatabase(url)
}

export {
  createScratchDatabase,
  DROP_DATABASE_MS,
  queryDatabase,
  type ScratchDatabase,
} from './test-scratch-db.ts'
