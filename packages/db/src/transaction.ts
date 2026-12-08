import { drizzle } from 'drizzle-orm/node-postgres'
import type pg from 'pg'
import { casing } from './casing.ts'
import type { Db } from './client.ts'
import * as schema from './schema/index.ts'

export type SqlExecutor = {
  executeSql: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>
}

export type ClientTransaction = { db: Db; executor: SqlExecutor }

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

export async function withClientTransaction<T>(
  pool: pg.Pool,
  fn: (tx: ClientTransaction) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
  let broken: Error | undefined
  const onError = (error: Error) => {
    broken ??= error
  }
  client.on('error', onError)
  try {
    await client.query('BEGIN')
    const db = drizzle({ client, schema, casing })
    const executor: SqlExecutor = {
      executeSql: (text, values) => client.query(text, values),
    }
    const result = await fn({ db, executor })
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch((rollbackError: unknown) => {
      broken ??= asError(rollbackError)
    })
    throw error
  } finally {
    client.release(broken)
    client.off('error', onError)
  }
}
