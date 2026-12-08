import { spawnSync } from 'node:child_process'
import diagnosticsChannel from 'node:diagnostics_channel'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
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
import { runImportGuideLinks } from './guide-links-command.ts'
import { GUIDE_LINK_SOURCE } from './guide-links.ts'
import { migrateDatabase } from './migrate.ts'
import { docs, gameVersions } from './schema/index.ts'
import {
  createDatabase,
  dropDatabase,
  randomName,
  testDatabaseUrl,
  urlForDatabase,
} from './test-databases.ts'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 120_000 })

const database = randomName('poe2_guide_links_cmd')
const url = urlForDatabase(testDatabaseUrl(), database)
const target = new URL(url)
const cli = join(import.meta.dirname, 'guide-links-cli.ts')
let root: string | undefined
let handle: DbHandle | undefined

function db(): Db {
  if (handle === undefined) throw new Error('the test database is not open')
  return handle.db
}

function dir(): string {
  if (root === undefined) throw new Error('no temp folder')
  return root
}

const list = {
  links: [
    {
      url: 'https://guides.example.com/poe2/a',
      title: 'Guide A',
      guideType: 'build',
      gameVersion: '0.5.5',
      risk: 'low',
    },
    {
      url: 'https://guides.example.com/poe2/b',
      title: 'Guide B',
      guideType: 'leveling',
    },
  ],
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'poe2-guide-links-'))
  writeFileSync(join(root, 'list.json'), JSON.stringify(list))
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
  await db().delete(docs).where(eq(docs.source, GUIDE_LINK_SOURCE))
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
  return db()
    .select({ sourceKey: docs.sourceKey, status: docs.status })
    .from(docs)
    .where(eq(docs.source, GUIDE_LINK_SOURCE))
    .orderBy(docs.sourceKey)
}

function portOf(first: unknown): string {
  if (Array.isArray(first)) return portOf(first[0])
  if (typeof first === 'object' && first !== null && 'port' in first) {
    return String(first.port)
  }
  return String(first)
}

function logged(lines: string[]) {
  return lines
    .filter(line => line !== '')
    .map(line => JSON.parse(line) as Record<string, unknown>)
}

async function run(argv: string[], env: Record<string, string> = {}) {
  const out: string[] = []
  const errors: string[] = []
  const code = await runImportGuideLinks({
    argv,
    env: { NODE_ENV: 'test', ENV_FILE: '', DATABASE_URL: url, ...env },
    root: dir(),
    cwd: dir(),
    destination: { write: (line: string) => out.push(line) },
    stderr: message => errors.push(message),
  })
  return { code, out: logged(out.join('').trim().split('\n')), errors }
}

describe('guide-links:import', () => {
  test('M7 a reviewed list file is imported, the log names the database and the counts', async () => {
    const { code, out, errors } = await run(['list.json'])
    expect(errors).toEqual([])
    expect(code).toBe(0)
    expect(out).toEqual([
      expect.objectContaining({
        msg: 'guide links imported',
        inserted: 2,
        updated: 0,
        unchanged: 0,
        promoted: 0,
        status: 'unreviewed',
        database: `${target.host}/${database}`,
      }),
    ])
    expect(JSON.stringify(out)).not.toContain(`${target.password}@`)
    expect(await stored()).toEqual([
      { sourceKey: 'https://guides.example.com/poe2/a', status: 'unreviewed' },
      { sourceKey: 'https://guides.example.com/poe2/b', status: 'unreviewed' },
    ])
  })

  test('M8 --reviewed stores reviewed rows and says so', async () => {
    const { code, out } = await run(['list.json', '--reviewed'])
    expect(code).toBe(0)
    expect(out[0]).toMatchObject({ status: 'reviewed', inserted: 2 })
    expect((await stored()).map(row => row.status)).toEqual([
      'reviewed',
      'reviewed',
    ])
  })

  test('M9 a relative path is read from INIT_CWD, not the cwd', async () => {
    const elsewhere = join(dir(), 'kb')
    mkdirSync(elsewhere, { recursive: true })
    writeFileSync(join(elsewhere, 'kb-list.json'), JSON.stringify(list))
    const { code } = await run(['kb-list.json'], { INIT_CWD: elsewhere })
    expect(code).toBe(0)
    expect(await stored()).toHaveLength(2)
  })

  test("M11 the import makes no HTTP request and opens no socket but the database's", async () => {
    const connect = vi.spyOn(net.Socket.prototype, 'connect')
    const fetch = vi.spyOn(globalThis, 'fetch')
    const requests: unknown[] = []
    const onRequest = (message: unknown) => requests.push(message)
    diagnosticsChannel.subscribe('undici:request:create', onRequest)
    try {
      const { code } = await run(['list.json'])
      expect(code).toBe(0)
      const ports = connect.mock.calls.map(call => portOf(call[0]))
      expect(ports.length).toBeGreaterThan(0)
      expect(new Set(ports)).toEqual(new Set([target.port || '5432']))
      expect(fetch).not.toHaveBeenCalled()
      expect(requests).toEqual([])
    } finally {
      diagnosticsChannel.unsubscribe('undici:request:create', onRequest)
      fetch.mockRestore()
      connect.mockRestore()
    }
  })

  test.each([[[]], [['--check']]])(
    'M15 an unknown version fails with exit 1, naming the link and the version, and writes nothing (%j)',
    async flags => {
      writeFileSync(
        join(dir(), 'unknown.json'),
        JSON.stringify({
          links: [list.links[0], { ...list.links[1], gameVersion: '0.5.3' }],
        }),
      )
      const { code, errors } = await run(['unknown.json', ...flags])
      expect(code).toBe(1)
      expect(errors.join('\n')).toContain('links[1]')
      expect(errors.join('\n')).toContain('0.5.3')
      expect(await stored()).toEqual([])
    },
  )

  test('M14 --check prints the counts it would write and writes nothing', async () => {
    const checked = await run(['list.json', '--check'])
    expect(checked.code).toBe(0)
    expect(checked.out).toEqual([
      expect.objectContaining({
        msg: 'guide links checked',
        inserted: 2,
        status: 'unreviewed',
      }),
    ])
    expect(await stored()).toEqual([])

    await run(['list.json'])
    const promoted = await run(['list.json', '--check', '--reviewed'])
    expect(promoted.out[0]).toMatchObject({
      msg: 'guide links checked',
      promoted: 2,
      status: 'reviewed',
    })
    expect((await stored()).map(row => row.status)).toEqual([
      'unreviewed',
      'unreviewed',
    ])
  })

  test('M13 the CLI imports a file and logs the counts', () => {
    const result = spawnSync(process.execPath, [cli, 'list.json'], {
      env: { NODE_ENV: 'test', ENV_FILE: '', DATABASE_URL: url, PATH: '' },
      cwd: dir(),
      encoding: 'utf8',
      timeout: 20_000,
    })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout.trim())).toMatchObject({
      msg: 'guide links imported',
      inserted: 2,
      database: `${target.host}/${database}`,
    })
  })
})
