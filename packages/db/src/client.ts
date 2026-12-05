import { ConfigError, scrubSecrets } from '@poe2/core'
import { drizzle, type NodePgQueryResultHKT } from 'drizzle-orm/node-postgres'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import pg from 'pg'
import { casing } from './casing.ts'
import * as schema from './schema/index.ts'

export type Db = PgDatabase<NodePgQueryResultHKT, typeof schema>

export type DbHandle = {
  db: Db
  pool: pg.Pool
  close: () => Promise<void>
}

export type DbOptions = {
  key?: string
  onError?: (error: Error) => void
  /** How long a query may wait for a connection. Unset: it waits for ever. */
  connectTimeoutMs?: number
}

export function requireUrl(url: string | undefined, key: string): string {
  if (url === undefined) {
    throw new ConfigError(`${key} is required to open the database`)
  }
  return url
}

function poolErrorReporter(url: string): (error: Error) => void {
  const scrub = scrubSecrets([url])
  return error => {
    const message = error.message || error.name
    console.error(`database pool error: ${scrub ? scrub(message) : message}`)
  }
}

export function createPool(
  url: string,
  onError: (error: Error) => void = poolErrorReporter(url),
  connectTimeoutMs?: number,
): pg.Pool {
  const pool = new pg.Pool({
    connectionString: url,
    ...(connectTimeoutMs === undefined
      ? {}
      : { connectionTimeoutMillis: connectTimeoutMs }),
  })
  pool.on('error', onError)
  return pool
}

export function createDb(
  url: string | undefined,
  { key = 'DATABASE_URL', onError, connectTimeoutMs }: DbOptions = {},
): DbHandle {
  const pool = createPool(requireUrl(url, key), onError, connectTimeoutMs)
  const db = drizzle({ client: pool, schema, casing })
  let closing: Promise<void> | undefined
  return { db, pool, close: () => (closing ??= pool.end()) }
}
