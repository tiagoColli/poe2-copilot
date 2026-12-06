import { basename, join } from 'node:path'
import {
  ConfigError,
  createLogger,
  findRepoRoot,
  loadDatabaseConfig,
  loadEnvFile,
  loggerSettings,
  scrubEnvSecrets,
  type Env,
} from '@poe2/core'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { createPool, requireUrl } from './client.ts'
import { installJobSchema } from './jobs-schema.ts'

export const migrationsFolder = join(import.meta.dirname, '../migrations')

export const SHARED_ENV_FILE = '.env.shared'

async function countApplied(pool: pg.Pool): Promise<number> {
  const table = await pool.query<{ exists: boolean }>(
    "select to_regclass('drizzle.__drizzle_migrations') is not null as exists",
  )
  if (table.rows[0]?.exists !== true) return 0
  const { rows } = await pool.query<{ count: number }>(
    'select count(*)::int as count from drizzle.__drizzle_migrations',
  )
  return rows[0]?.count ?? 0
}

export type MigrateResult = {
  applied: number
  jobSchemaVersion: number | null
}

export async function migrateDatabase(url: string): Promise<MigrateResult> {
  const pool = createPool(url)
  let applied: number
  try {
    const before = await countApplied(pool)
    await migrate(drizzle({ client: pool }), { migrationsFolder })
    applied = (await countApplied(pool)) - before
  } finally {
    await pool.end()
  }
  const { version } = await installJobSchema(url)
  return { applied, jobSchemaVersion: version }
}

export type MigrateOptions = {
  env: Record<string, string | undefined>
  root?: string | undefined
  destination?: Parameters<typeof createLogger>[1]
  stderr?: (message: string) => void
  shared?: boolean
}

function messageOf(error: Error): string {
  const code = (error as { code?: unknown }).code
  return error.message || `${error.name} (${String(code)})`
}

function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const text = messageOf(error)
  return error.cause instanceof Error
    ? `${text}\n${messageOf(error.cause)}`
    : text
}

export function describeError(error: unknown, env: Env): string {
  if (error instanceof ConfigError) return error.message
  return scrubEnvSecrets(env, errorText(error))
}

export async function runMigrate({
  env,
  root = findRepoRoot(),
  destination,
  stderr = console.error,
  shared = false,
}: MigrateOptions): Promise<number> {
  if (!shared && basename(env.ENV_FILE ?? '') === SHARED_ENV_FILE) {
    stderr(
      `ENV_FILE=${SHARED_ENV_FILE} points at the shared database: use pnpm db:migrate:shared`,
    )
    return 1
  }
  try {
    loadEnvFile(env, root)
    const config = loadDatabaseConfig(env)
    const url = requireUrl(config.DATABASE_URL, 'DATABASE_URL')
    const started = performance.now()
    const { applied, jobSchemaVersion } = await migrateDatabase(url)
    const durationMs = Math.round(performance.now() - started)
    createLogger(loggerSettings(config), destination).info(
      { applied, jobSchemaVersion, durationMs, migrationsFolder },
      'migrations applied',
    )
    return 0
  } catch (error) {
    stderr(describeError(error, env))
    return 1
  }
}
