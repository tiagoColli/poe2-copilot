import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'
import { createDb, type Db, type DbHandle } from './client.ts'
import { runSetLeagueStart } from './league-command.ts'
import { migrateDatabase } from './migrate.ts'
import { gameVersions, leagues } from './schema/index.ts'
import {
  createDatabase,
  dropDatabase,
  randomName,
  testDatabaseUrl,
  urlForDatabase,
} from './test-databases.ts'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 120_000 })

const database = randomName('poe2_league_cmd')
const url = urlForDatabase(testDatabaseUrl(), database)
const cli = join(import.meta.dirname, 'league-cli.ts')
const NAME = 'Command Test League'
const start = new Date('2026-09-04T20:00:00Z')
let root: string | undefined
let handle: DbHandle | undefined

function db(): Db {
  if (handle === undefined) throw new Error('the test database is not open')
  return handle.db
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'poe2-league-'))
  await createDatabase(testDatabaseUrl(), database)
  await migrateDatabase(url)
  handle = createDb(url)
  await db()
    .insert(gameVersions)
    .values({
      version: '0.5.5',
      releasedAt: new Date('2026-09-02T22:36:00Z'),
      releasedAtEstimated: false,
    })
})

beforeEach(async () => {
  await db().delete(leagues)
  await db().insert(leagues).values({ name: NAME, realm: 'poe2', active: true })
})

afterAll(async () => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true })
  try {
    await handle?.close()
  } finally {
    await dropDatabase(testDatabaseUrl(), database)
  }
})

async function stored() {
  return db().select().from(leagues).where(eq(leagues.name, NAME))
}

describe('league:set-start', () => {
  test("league:set-start sets a known league's start, names the database and exits 0", async () => {
    const result = spawnSync(
      process.execPath,
      [cli, NAME, start.toISOString()],
      {
        env: { NODE_ENV: 'test', ENV_FILE: '', DATABASE_URL: url },
        cwd: root,
        encoding: 'utf8',
        timeout: 20_000,
      },
    )
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    const target = new URL(url)
    expect(JSON.parse(result.stdout.trim())).toMatchObject({
      msg: 'league start set',
      name: NAME,
      startsAt: start.toISOString(),
      gameVersion: '0.5.5',
      database: `${target.host}/${database}`,
    })
    expect(result.stdout).not.toContain(`${target.password}@`)
    expect(await stored()).toEqual([
      expect.objectContaining({ startsAt: start, startsAtEstimated: false }),
    ])
  })

  test('an unknown league exits 1, names it on stderr and writes nothing', async () => {
    const errors: string[] = []
    const code = await runSetLeagueStart({
      argv: ['No Such League', '2099-01-01'],
      env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_URL: url },
      root,
      stderr: message => errors.push(message),
    })
    expect(code).toBe(1)
    expect(errors.join('\n')).toContain('No Such League')
    expect(await db().select().from(leagues)).toEqual([
      expect.objectContaining({ name: NAME, startsAt: null }),
    ])
  })
})
