import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { migrateDatabase, runMigrate } from './migrate.ts'
import { DROP_DATABASE_MS } from './test-scratch-db.ts'
import {
  createDatabase,
  dropDatabase,
  hasVector,
  JOB_SCHEMA_VERSION,
  journalRows,
  migrationCount,
  queryOne,
  randomName,
  testDatabaseUrl,
  urlForDatabase,
} from './test-databases.ts'

const serverUrl = testDatabaseUrl()

async function jobSchemaVersion(url: string): Promise<number | undefined> {
  const found = await queryOne<{ found: boolean }>(
    url,
    "select to_regclass('pgboss.version') is not null as found",
  )
  if (found?.found !== true) return undefined
  const row = await queryOne<{ version: number }>(
    url,
    'select version from pgboss.version',
  )
  return row?.version
}
const created: string[] = []
let root: string

async function freshDatabase(): Promise<string> {
  const name = `${randomName('poe2_fresh')}_test`
  created.push(name)
  await createDatabase(serverUrl, name)
  return urlForDatabase(serverUrl, name)
}

const FRESH_DATABASE_MS = 30_000

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'poe2-migrate-'))
})

afterAll(async () => {
  rmSync(root, { recursive: true, force: true })
  await Promise.all(created.map(name => dropDatabase(serverUrl, name)))
}, DROP_DATABASE_MS)

describe('migrateDatabase', { timeout: FRESH_DATABASE_MS }, () => {
  test('migrations alone build a fresh database: vector extension installed', async () => {
    const url = await freshDatabase()
    expect(await hasVector(url)).toBe(false)
    expect(await migrateDatabase(url)).toEqual({
      applied: migrationCount(),
      jobSchemaVersion: JOB_SCHEMA_VERSION,
    })
    expect(await hasVector(url)).toBe(true)
    expect(await journalRows(url)).toBe(migrationCount())
  })

  test('running migrate twice applies nothing new', async () => {
    const url = await freshDatabase()
    await migrateDatabase(url)
    expect(await migrateDatabase(url)).toEqual({
      applied: 0,
      jobSchemaVersion: JOB_SCHEMA_VERSION,
    })
    expect(await journalRows(url)).toBe(migrationCount())
  })

  test('migrateDatabase installs the pg-boss schema on a fresh database', async () => {
    const url = await freshDatabase()
    expect(await jobSchemaVersion(url)).toBeUndefined()
    await migrateDatabase(url)
    expect(await jobSchemaVersion(url)).toBe(JOB_SCHEMA_VERSION)
  })

  test('the integration setup migrated the test database', async () => {
    expect(await journalRows(serverUrl)).toBe(migrationCount())
  })
})

describe('runMigrate', { timeout: FRESH_DATABASE_MS }, () => {
  async function run(databaseUrl: string) {
    let out = ''
    const errors: string[] = []
    const destination = new Writable({
      write(chunk: Buffer | string, _encoding, callback) {
        out += chunk.toString()
        callback()
      },
    })
    const code = await runMigrate({
      env: { NODE_ENV: 'test', DATABASE_URL: databaseUrl },
      root,
      destination,
      stderr: message => errors.push(message),
    })
    return { code, out, err: errors.join('\n') }
  }

  test('logs what it applied, never the URL', async () => {
    const url = await freshDatabase()
    const { code, out, err } = await run(url)
    expect(code).toBe(0)
    expect(err).toBe('')
    expect(JSON.parse(out)).toMatchObject({
      msg: 'migrations applied',
      applied: migrationCount(),
      jobSchemaVersion: JOB_SCHEMA_VERSION,
      durationMs: expect.any(Number) as number,
    })
    expect(out).not.toContain(url)
  })

  test('runMigrate with a wrong password exits 1, prints the pg error, never the password', async () => {
    const wrong = new URL(serverUrl)
    wrong.password = 'wrong-pw-83'
    const { code, out, err } = await run(wrong.href)
    expect(code).toBe(1)
    expect(err).toContain('password authentication failed')
    expect(err).not.toContain('wrong-pw-83')
    expect(out).toBe('')
  })
})
