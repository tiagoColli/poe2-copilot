import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'
import { runSetGameVersion } from './game-version-command.ts'
import { gameVersions } from './schema/index.ts'
import { testConfig, testDatabaseUrl } from './test-databases.ts'
import { createTestDb } from './testing.ts'

vi.setConfig({ testTimeout: 30_000 })

const handle = createTestDb(testConfig())
const { db } = handle
const url = testDatabaseUrl()
const cli = join(import.meta.dirname, 'game-version-cli.ts')
const date = new Date('2099-01-01T00:00:00Z')
let root: string

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'poe2-game-version-'))
})

async function removeVersion() {
  await db.delete(gameVersions).where(eq(gameVersions.version, '98.7.6'))
}

beforeEach(removeVersion)
afterEach(removeVersion)

afterAll(async () => {
  rmSync(root, { recursive: true, force: true })
  await handle.close()
})

async function stored() {
  return db
    .select()
    .from(gameVersions)
    .where(eq(gameVersions.version, '98.7.6'))
}

describe('game-version:set', () => {
  test('game-version:set creates 98.7.6 with a confirmed date and exits 0', async () => {
    const errors: string[] = []
    const code = await runSetGameVersion({
      argv: ['98.7.6', '2099-01-01'],
      env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_URL: url },
      root,
      stderr: message => errors.push(message),
    })
    expect(errors).toEqual([])
    expect(code).toBe(0)
    expect(await stored()).toEqual([
      expect.objectContaining({ releasedAt: date, releasedAtEstimated: false }),
    ])
  })

  test('the CLI file sets a version when run with node', async () => {
    const result = spawnSync(process.execPath, [cli, '98.7.6', '2099-01-01'], {
      env: { NODE_ENV: 'test', ENV_FILE: '', DATABASE_URL: url },
      cwd: root,
      encoding: 'utf8',
      timeout: 20_000,
    })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout.trim())).toMatchObject({
      version: '98.7.6',
      releasedAt: date.toISOString(),
      outcome: 'created',
      msg: 'game version set',
    })
    expect(await stored()).toEqual([
      expect.objectContaining({ releasedAt: date, releasedAtEstimated: false }),
    ])
  })
})
