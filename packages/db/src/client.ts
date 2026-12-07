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
  /** Postgres cancels a statement that runs longer. Unset: no limit. */
  statementTimeoutMs?: number
  /**
   * The client stops waiting for an answer after this long, for a server
   * that no longer answers. It must be larger than `statementTimeoutMs`;
   * when only that one is given, this is 5 s more.
   */
  queryTimeoutMs?: number
}

export type PoolOptions = Omit<DbOptions, 'key'>

const QUERY_TIMEOUT_MARGIN_MS = 5000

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

function checkTimeout(name: string, value: number | undefined): void {
  if (value !== undefined && !(Number.isSafeInteger(value) && value > 0)) {
    throw new Error(`database: ${name} must be a positive whole number`)
  }
}

function queryTimeouts({ statementTimeoutMs, queryTimeoutMs }: PoolOptions) {
  checkTimeout('statementTimeoutMs', statementTimeoutMs)
  checkTimeout('queryTimeoutMs', queryTimeoutMs)
  if (statementTimeoutMs === undefined) {
    return queryTimeoutMs === undefined ? {} : { query_timeout: queryTimeoutMs }
  }
  const query = queryTimeoutMs ?? statementTimeoutMs + QUERY_TIMEOUT_MARGIN_MS
  if (query <= statementTimeoutMs) {
    throw new Error(
      'database: queryTimeoutMs must be larger than statementTimeoutMs',
    )
  }
  return { statement_timeout: statementTimeoutMs, query_timeout: query }
}

function refuseUrlTimeouts(url: string, key: string, options: PoolOptions) {
  const { statementTimeoutMs, queryTimeoutMs } = options
  if (statementTimeoutMs === undefined && queryTimeoutMs === undefined) return
  const params = URL.parse(url)?.searchParams
  for (const param of ['statement_timeout', 'query_timeout']) {
    if (params?.has(param) === true) {
      throw new ConfigError(
        `${key} must not set ${param}: the process sets its own`,
      )
    }
  }
}

export function createPool(url: string, options: PoolOptions = {}): pg.Pool {
  const { onError = poolErrorReporter(url), connectTimeoutMs } = options
  const pool = new pg.Pool({
    connectionString: url,
    ...(connectTimeoutMs === undefined
      ? {}
      : { connectionTimeoutMillis: connectTimeoutMs }),
    ...queryTimeouts(options),
  })
  pool.on('error', onError)
  return pool
}

export function createDb(
  url: string | undefined,
  { key = 'DATABASE_URL', ...options }: DbOptions = {},
): DbHandle {
  const required = requireUrl(url, key)
  refuseUrlTimeouts(required, key, options)
  const pool = createPool(required, options)
  const db = drizzle({ client: pool, schema, casing })
  let closing: Promise<void> | undefined
  return { db, pool, close: () => (closing ??= pool.end()) }
}
