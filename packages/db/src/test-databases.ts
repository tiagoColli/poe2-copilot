import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  loadDatabaseConfig,
  loadEnvFile,
  type DatabaseConfig,
} from '@poe2/core'
import pg from 'pg'
import { requireUrl } from './client.ts'
import { migrationsFolder } from './migrate.ts'

export const JOB_SCHEMA_VERSION = 48

export function testConfig(): Readonly<DatabaseConfig> {
  loadEnvFile(process.env)
  return loadDatabaseConfig(process.env)
}

export function testDatabaseUrl(): string {
  return requireUrl(testConfig().TEST_DATABASE_URL, 'TEST_DATABASE_URL')
}

export function randomName(prefix: string): string {
  return `${prefix}_${randomBytes(4).toString('hex')}`
}

export function urlForDatabase(url: string, database: string): string {
  const next = new URL(url)
  next.pathname = `/${database}`
  return next.href
}

export function migrationCount(): number {
  const journal = JSON.parse(
    readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: unknown[] }
  return journal.entries.length
}

async function withClient<T>(
  url: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: url })
  try {
    await client.connect()
    return await fn(client)
  } finally {
    await client.end()
  }
}

export async function createDatabase(url: string, name: string): Promise<void> {
  await withClient(url, client =>
    client.query(
      `CREATE DATABASE ${client.escapeIdentifier(name)} TEMPLATE template0`,
    ),
  )
}

export async function dropDatabase(url: string, name: string): Promise<void> {
  await withClient(url, client =>
    client.query(
      `DROP DATABASE IF EXISTS ${client.escapeIdentifier(name)} WITH (FORCE)`,
    ),
  )
}

export async function queryOne<R extends pg.QueryResultRow>(
  url: string,
  text: string,
): Promise<R | undefined> {
  return withClient(url, async client => (await client.query<R>(text)).rows[0])
}

export async function hasVector(url: string): Promise<boolean> {
  const row = await queryOne<{ found: boolean }>(
    url,
    "select exists (select 1 from pg_extension where extname = 'vector') as found",
  )
  return row?.found === true
}

export async function journalRows(url: string): Promise<number> {
  const row = await queryOne<{ n: number }>(
    url,
    'select count(*)::int as n from drizzle.__drizzle_migrations',
  )
  return row?.n ?? 0
}
