import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createFileBlobBackend,
  createLogger,
  createRedactor,
  loadDatabaseConfig,
  loadEnvFile,
} from '@poe2/core'
import {
  createRawStore,
  createRunStore,
  docs,
  ensureGameVersion,
  ingestRuns,
  rawObjects,
  type Db,
} from '@poe2/db'
import { createTestDb, withRollback } from '@poe2/db/testing'
import { gggtracker, rawRegistry } from '@poe2/sources'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import type { JobContext } from '../define.ts'
import { runJobOnce } from '../run.ts'
import { testJobContext } from '../test-context.ts'
import { patchNotes } from './feed-job.ts'
import { runAddPatchNote } from './paste-command.ts'

const factories = vi.hoisted(() => ({
  http: vi.fn(),
  sources: vi.fn(),
}))

vi.mock('@poe2/core', async importOriginal => ({
  ...(await importOriginal<typeof import('@poe2/core')>()),
  createHttpClient: factories.http.mockImplementation(() => {
    throw new Error('the paste command built an HTTP client')
  }),
}))

vi.mock('@poe2/sources', async importOriginal => ({
  ...(await importOriginal<typeof import('@poe2/sources')>()),
  createSources: factories.sources.mockImplementation(() => {
    throw new Error('the paste command built the sources')
  }),
}))

vi.setConfig({ testTimeout: 30_000 })

loadEnvFile(process.env)
const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle
let dir: string

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'poe2-paste-command-'))
  mkdirSync(join(dir, 'elsewhere'))
  writeFileSync(
    join(dir, 'note.html'),
    '<h3>0.5.5h Patch Notes</h3><br/><ul><li>Pasted change from the command.</li></ul>',
  )
})

afterAll(async () => {
  rmSync(dir, { recursive: true, force: true })
  await handle.close()
})

const THREAD_URL = 'https://www.pathofexile.com/forum/view-thread/4016603'

function flags(title = '0.5.5h Patch Notes', extra: string[] = []): string[] {
  return [
    '--url',
    THREAD_URL,
    '--title',
    title,
    '--date',
    '2026-11-17T15:23:33-08:00',
    '--file',
    'note.html',
    ...extra,
  ]
}

type AddOptions = {
  env?: Record<string, string | undefined>
  cwd?: string
}

async function add(
  tx: Db | null,
  argv: string[],
  { env = {}, cwd = dir }: AddOptions = {},
) {
  const out: string[] = []
  const err: string[] = []
  const opened: string[] = []
  const code = await runAddPatchNote({
    argv,
    env: {
      DATABASE_URL: 'postgres://poe2:poe2@localhost:5432/unused',
      RAW_STORE_PATH: join(dir, 'raw'),
      LOG_LEVEL: 'silent',
      USER: 'tester',
      ...env,
    },
    root: dir,
    cwd,
    now: new Date('2026-12-07T12:00:00Z'),
    stdout: line => out.push(line),
    stderr: line => err.push(line),
    openDb: url => {
      opened.push(String(url))
      if (tx === null) throw new Error('no database in this test')
      return { db: tx, close: () => Promise.resolve() }
    },
  })
  return { code, out, err, opened }
}

async function runWithFailingDb() {
  const err: string[] = []
  const code = await runAddPatchNote({
    argv: flags(),
    env: {
      DATABASE_URL: 'postgres://poe2:s3cret-pw-xyz@localhost:5432/unused',
      RAW_STORE_PATH: join(dir, 'raw'),
      LOG_LEVEL: 'silent',
      USER: 'tester',
    },
    root: dir,
    cwd: dir,
    now: new Date('2026-12-07T12:00:00Z'),
    stdout: () => undefined,
    stderr: line => err.push(line),
    openDb: url => {
      throw new Error(`cannot reach ${String(url)}`)
    },
  })
  return { code, err }
}

async function stored(tx: Db) {
  return tx.select().from(docs).where(eq(docs.sourceKey, 'thread:4016603'))
}

async function pasteRuns(tx: Db) {
  return tx
    .select()
    .from(ingestRuns)
    .where(eq(ingestRuns.job, 'patch-notes-paste'))
}

async function feedRun(tx: Db) {
  const page = {
    activity: [
      {
        type: 'forum_post',
        data: {
          id: 26893395,
          thread_id: 4016603,
          thread_title: '0.5.5h Patch Notes',
          forum_id: 2212,
          forum_name: 'Early Access Patch Notes',
          poster: 'Synthetic_GGG',
          time: '2026-11-17T15:23:33-08:00',
          body_html: '<h3>0.5.5h Patch Notes</h3><br/><ul><li>Feed.</li></ul>',
          host: 'www.pathofexile.com',
        },
      },
    ],
    next: null,
  }
  const fetch = (() =>
    Promise.resolve({
      data: gggtracker.endpoints.activity.response.parse(page),
      body: Buffer.from(JSON.stringify(page)),
      fetchedAt: new Date('2026-12-07T12:00:00Z'),
      cache: 'miss' as const,
    })) as unknown as JobContext['sources']['fetch']
  await runJobOnce(
    patchNotes,
    {
      http: testJobContext().http,
      sources: { ...testJobContext().sources, fetch },
      db: tx,
      rawStore: createRawStore({
        db: tx,
        backend: createFileBlobBackend(join(dir, 'raw')),
        registry: rawRegistry,
      }),
      runStore: createRunStore(tx),
      redactor: createRedactor({}),
    },
    {
      logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
      id: randomUUID(),
    },
  )
}

describe('pnpm patch-note:add', () => {
  test('a pasted note is stored with its URL, title, date and text, with no worker running', async () => {
    await withRollback(db, async tx => {
      const { code, out, err } = await add(tx, flags())
      expect(err).toEqual([])
      expect(code).toBe(0)
      const [row] = await stored(tx)
      expect(row).toMatchObject({
        url: THREAD_URL,
        title: '0.5.5h Patch Notes',
        publishedAt: new Date('2026-11-17T23:23:33Z'),
        meta: { via: 'paste', pinned: false },
      })
      expect(row?.body).toContain('- Pasted change from the command.')
      expect(JSON.parse(out[0] ?? '{}')).toEqual({
        outcome: 'inserted',
        docId: row?.id,
      })
    })
  })

  test('the paste command makes no request to a content source', async () => {
    await withRollback(db, async tx => {
      const { code } = await add(tx, flags())
      expect(code).toBe(0)
      expect(factories.http).not.toHaveBeenCalled()
      expect(factories.sources).not.toHaveBeenCalled()
    })
  })

  test('a paste then a feed run leave one row', async () => {
    await withRollback(db, async tx => {
      expect((await add(tx, flags())).code).toBe(0)
      await feedRun(tx)
      const rows = await stored(tx)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.meta).toMatchObject({ via: 'gggtracker' })
    })
  })

  test('a paste over a feed row is refused without --replace', async () => {
    await withRollback(db, async tx => {
      await feedRun(tx)
      const { code, err } = await add(tx, flags())
      expect(code).toBe(1)
      expect(err.join('\n')).toContain('--replace')
      expect(await pasteRuns(tx)).toEqual([])
      expect(
        await tx
          .select()
          .from(rawObjects)
          .where(eq(rawObjects.source, 'manual')),
      ).toEqual([])
      expect((await stored(tx))[0]?.meta).toMatchObject({ via: 'gggtracker' })
    })
  })

  test('--replace over a feed row stores the paste, pinned', async () => {
    await withRollback(db, async tx => {
      await feedRun(tx)
      const { code } = await add(tx, flags('0.5.5h Patch Notes', ['--replace']))
      expect(code).toBe(0)
      expect((await stored(tx))[0]?.meta).toMatchObject({
        via: 'paste',
        pinned: true,
      })
    })
  })

  test('a paste puts the file in the raw store and logs a cli run', async () => {
    await withRollback(db, async tx => {
      await add(tx, flags())
      const [raw] = await tx
        .select()
        .from(rawObjects)
        .where(
          and(
            eq(rawObjects.source, 'manual'),
            eq(rawObjects.dataset, 'patch-note'),
          ),
        )
      expect(raw).toMatchObject({ label: '0.5.5h', contentType: 'text/html' })
      const runs = await pasteRuns(tx)
      expect(runs).toHaveLength(1)
      expect(runs[0]).toMatchObject({
        source: 'manual',
        dataset: 'patch-note',
        trigger: 'cli',
        startedBy: 'tester',
        rawHash: raw?.hash,
        status: 'succeeded',
      })
    })
  })

  test('C7: a failing paste exits 1 with the reason and closes the run failed', async () => {
    await withRollback(db, async tx => {
      await ensureGameVersion(tx, '0.5.4', {
        releasedAt: new Date('2026-12-01T00:00:00Z'),
        estimated: false,
        log: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
      })
      const { code, err } = await add(tx, flags('0.5.5 Patch Notes'))
      expect(code).toBe(1)
      expect(err.join('\n')).toContain('0.5.5')
      expect((await pasteRuns(tx))[0]?.status).toBe('failed')
    })
  })

  test('C9: a relative --file resolves against INIT_CWD before the working folder', async () => {
    await withRollback(db, async tx => {
      const { code, err } = await add(tx, flags(), {
        cwd: join(dir, 'elsewhere'),
        env: { INIT_CWD: dir },
      })
      expect(err).toEqual([])
      expect(code).toBe(0)
    })
  })

  test('C10: an error holding the database password is printed without it', async () => {
    const { code, err } = await runWithFailingDb()
    expect(code).toBe(1)
    expect(err.join('\n')).toContain('cannot reach')
    expect(err.join('\n')).not.toContain('s3cret-pw-xyz')
  })

  test('C11: a paste with no USER set is stored with no starter', async () => {
    await withRollback(db, async tx => {
      const { code, err } = await add(tx, flags(), { env: { USER: undefined } })
      expect(err).toEqual([])
      expect(code).toBe(0)
      expect((await pasteRuns(tx))[0]).toMatchObject({
        trigger: 'cli',
        startedBy: null,
        status: 'succeeded',
      })
    })
  })

  test('C8: invalid flags print the usage and open no database', async () => {
    const { code, err, opened } = await add(null, ['--url', THREAD_URL])
    expect(code).toBe(1)
    expect(err.join('\n')).toContain('usage: pnpm patch-note:add')
    expect(opened).toEqual([])
  })
})
