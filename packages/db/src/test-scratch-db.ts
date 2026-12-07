import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { testDatabaseUrl } from './test-databases.ts'

export async function queryDatabase<R extends pg.QueryResultRow>(
  url: string,
  text: string,
  values: unknown[] = [],
): Promise<R[]> {
  const client = new pg.Client({ connectionString: url })
  try {
    await client.connect()
    return (await client.query<R>(text, values)).rows
  } finally {
    await client.end()
  }
}

// dropping a database is slow when several checkouts share one Postgres
export const DROP_DATABASE_MS = 120_000

export type ScratchDatabase = { url: string; drop: () => Promise<void> }

/**
 * An empty database of its own on the test server, so a test that commits
 * rows cannot meet another file's rows. It has no tables until the test
 * migrates it.
 */
export async function createScratchDatabase(): Promise<ScratchDatabase> {
  const serverUrl = testDatabaseUrl()
  const name = `poe2_scratch_${randomBytes(4).toString('hex')}_test`
  await queryDatabase(serverUrl, `create database "${name}" template template0`)
  const next = new URL(serverUrl)
  next.pathname = `/${name}`
  const drop = async () => {
    await queryDatabase(
      serverUrl,
      `drop database if exists "${name}" with (force)`,
    )
  }
  return { url: next.href, drop }
}
