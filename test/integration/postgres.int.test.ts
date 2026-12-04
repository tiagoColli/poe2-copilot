import { loadDatabaseConfig, loadEnvFile } from '@poe2/core'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

loadEnvFile(process.env)
const config = loadDatabaseConfig(process.env)

function databaseOf(url: string | undefined, key: string) {
  if (url === undefined) throw new Error(`${key} is not set`)
  return { url, database: new URL(url).pathname.slice(1) }
}

describe.each([
  { label: 'dev', ...databaseOf(config.DATABASE_URL, 'DATABASE_URL') },
  {
    label: 'test',
    ...databaseOf(config.TEST_DATABASE_URL, 'TEST_DATABASE_URL'),
  },
])('$label database', ({ url, database }) => {
  const client = new pg.Client({ connectionString: url })

  beforeAll(async () => {
    await client.connect()
  })

  afterAll(async () => {
    await client.end()
  })

  test('connects to its own database', async () => {
    const { rows } = await client.query<{ name: string }>(
      'select current_database() as name',
    )
    expect(rows[0]?.name).toBe(database)
  })

  test('has the vector extension installed', async () => {
    const { rows } = await client.query(
      "select 1 from pg_extension where extname = 'vector'",
    )
    expect(rows).toHaveLength(1)
  })

  test('runs Postgres 18', async () => {
    const { rows } = await client.query<{ version: string }>(
      "select current_setting('server_version_num') as version",
    )
    const version = Number(rows[0]?.version)
    expect(version).toBeGreaterThanOrEqual(180000)
    expect(version).toBeLessThan(190000)
  })
})
