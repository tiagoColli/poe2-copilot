import { randomBytes } from 'node:crypto'
import { loadDatabaseConfig, loadEnvFile } from '@poe2/core'
import pg from 'pg'

export function testDatabaseUrl(): string {
  loadEnvFile(process.env)
  const url = loadDatabaseConfig(process.env).TEST_DATABASE_URL
  if (url === undefined) throw new Error('TEST_DATABASE_URL is required')
  return url
}

export async function query<R extends pg.QueryResultRow>(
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

export type ScratchDatabase = { url: string; drop: () => Promise<void> }

/**
 * An empty database of its own on the test server, so a test that commits
 * rows cannot meet another file's rows. It has no tables until the test
 * migrates it.
 */
export async function createScratchDatabase(): Promise<ScratchDatabase> {
  const serverUrl = testDatabaseUrl()
  const name = `poe2_scratch_${randomBytes(4).toString('hex')}_test`
  await query(serverUrl, `create database "${name}" template template0`)
  const next = new URL(serverUrl)
  next.pathname = `/${name}`
  const drop = async () => {
    await query(serverUrl, `drop database if exists "${name}" with (force)`)
  }
  return { url: next.href, drop }
}
