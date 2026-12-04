import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { installJobSchema } from './jobs-schema.ts'
import { testDatabaseUrl } from './test-databases.ts'

const url = testDatabaseUrl()
const schema = `pgboss_i_${randomBytes(4).toString('hex')}`

async function query<R extends pg.QueryResultRow>(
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

beforeAll(async () => {
  await installJobSchema(url, schema)
})

afterAll(async () => {
  await query(`drop schema if exists "${schema}" cascade`)
})

describe('installJobSchema', () => {
  test('finishes pending background migrations before it returns', async () => {
    const [entry] = await query<{ id: string }>(
      `insert into "${schema}".bam (name, version, table_name, command)
       select 'probe', version, 'job', 'select pg_sleep(0.3)' from "${schema}".version
       returning id`,
    )
    await query(`update "${schema}".version set bam_on = null`)
    await installJobSchema(url, schema)
    const [row] = await query<{ status: string }>(
      `select status from "${schema}".bam where id = $1`,
      [entry?.id],
    )
    expect(row?.status).toBe('completed')
  })
})
