import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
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
  docChunks,
  docs,
  ensureGameVersion,
  gameVersions,
  ingestEvents,
  ingestRuns,
  rawObjects,
  type Db,
} from '@poe2/db'
import { createTestDb, withRollback } from '@poe2/db/testing'
import {
  gggtracker,
  rawRegistry,
  SourceResponseError,
  SourceSchemaError,
} from '@poe2/sources'
import { and, asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import type { JobContext, JobRuntime } from '../define.ts'
import { runJobOnce } from '../run.ts'
import { testJobContext } from '../test-context.ts'
import { patchNotes, runPatchNoteFeed, type FeedOptions } from './feed-job.ts'
import { FLOOR_THREAD_ID, matchPatchNoteTitle } from './rules.ts'
import { storePatchNote } from './store.ts'

vi.setConfig({ testTimeout: 30_000 })

loadEnvFile(process.env)
const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle
const silent = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
let rawRoot: string

beforeAll(() => {
  rawRoot = mkdtempSync(join(tmpdir(), 'poe2-feed-job-'))
})

afterAll(async () => {
  rmSync(rawRoot, { recursive: true, force: true })
  await handle.close()
})

type Page = z.input<typeof gggtracker.endpoints.activity.response>
type Item = Page['activity'][number]

function post(
  id: number,
  threadId: number,
  title: string,
  time: string,
  overrides: Record<string, unknown> = {},
): Item {
  return {
    type: 'forum_post',
    data: {
      id,
      thread_id: threadId,
      thread_title: title,
      forum_id: 2212,
      forum_name: 'Early Access Patch Notes',
      poster: 'Synthetic_GGG',
      time,
      body_html: `<h3>${title}</h3><br/><ul><li>Synthetic body for post ${String(id)}.</li></ul>`,
      host: 'www.pathofexile.com',
      ...overrides,
    },
  }
}

const reddit: Item = { type: 'reddit_comment', data: { id: 'r1' } }
const other = (id: number, threadId: number, forumId: number, title: string) =>
  post(id, threadId, title, '2026-11-18T06:00:00-08:00', {
    forum_id: forumId,
    forum_name: `Forum ${String(forumId)}`,
  })

const NOTE_55H = post(
  26893395,
  4016665,
  '0.5.5h Patch Notes',
  '2026-11-17T15:23:33-08:00',
)
const REPLY_55H = post(
  26893400,
  4016665,
  '0.5.5h Patch Notes',
  '2026-11-17T16:00:00-08:00',
)
const HOTFIX = post(
  26880148,
  4013539,
  '0.5.5 Hotfix 10',
  '2026-11-09T17:13:10-08:00',
)
const NOTE_55 = post(
  26800000,
  3990000,
  '0.5.5 Patch Notes',
  '2026-09-02T12:00:00-07:00',
)
const UPDATE_50 = post(
  26639681,
  3932540,
  'Content Update 0.5.0 — Path of Exile 2: Return of the Ancients',
  '2026-05-21T16:30:00-07:00',
)
const OLD_THREAD_REPLY = post(
  26650000,
  FLOOR_THREAD_ID - 1,
  '0.4.0j Patch Notes',
  '2026-05-25T10:00:00Z',
)
const BEFORE_FLOOR = post(
  26500000,
  3920000,
  '0.4.0k Patch Notes',
  '2026-04-01T10:00:00Z',
)

/** The AC3 fixture over three pages; page 3 reaches past the floor. */
function ac3Pages(): Record<string, Page> {
  return {
    first: {
      activity: [
        reddit,
        other(
          26900010,
          4016700,
          584,
          'Confused about buying beta, but not having access',
        ),
        other(26900009, 4016699, 2294, '0.5.5c パッチノート'),
        other(26900008, 4016698, 2211, '0.5.0b Incident Report'),
        other(26900007, 4016697, 1374, 'Server Maintenance'),
        other(26900006, 4016696, 723, '[Xbox] 3.30.0e Patch Notes'),
        other(26900005, 4016695, 366, '3.30.0e Patch Notes'),
        post(
          26900004,
          4016694,
          'Server Maintenance',
          '2026-11-18T03:00:00-08:00',
        ),
        REPLY_55H,
        NOTE_55H,
      ],
      next: 'c2',
    },
    c2: { activity: [HOTFIX, NOTE_55], next: 'c3' },
    c3: { activity: [OLD_THREAD_REPLY, UPDATE_50, BEFORE_FLOOR], next: 'c4' },
  }
}

const POE2_NOTES = [
  'thread:3932540',
  'thread:3990000',
  'thread:4013539',
  'thread:4016665',
]

type Served = Page | Error

function feed(pages: Record<string, Served>, onServe?: (key: string) => void) {
  const calls: string[] = []
  const fetch = ((
    _adapter: unknown,
    _endpoint: unknown,
    params: { next?: string },
  ) => {
    const key = params.next ?? 'first'
    calls.push(key)
    onServe?.(key)
    const page = pages[key]
    if (page === undefined) return Promise.reject(new Error(`no page ${key}`))
    if (page instanceof Error) return Promise.reject(page)
    const data = gggtracker.endpoints.activity.response.parse(page)
    return Promise.resolve({
      data,
      body: Buffer.from(JSON.stringify(page)),
      fetchedAt: new Date('2026-12-07T12:00:00Z'),
      cache: 'miss' as const,
    })
  }) as unknown as JobContext['sources']['fetch']
  return { calls, fetch }
}

function runtimeFor(tx: Db, fetch: JobContext['sources']['fetch']): JobRuntime {
  return {
    http: testJobContext().http,
    sources: { ...testJobContext().sources, fetch },
    db: tx,
    rawStore: createRawStore({
      db: tx,
      backend: createFileBlobBackend(rawRoot),
      registry: rawRegistry,
    }),
    runStore: createRunStore(tx),
    redactor: createRedactor({}),
  }
}

async function run(
  tx: Db,
  pages: Record<string, Served>,
  options: FeedOptions & {
    signal?: AbortSignal
    onServe?: (key: string) => void
  } = {},
) {
  const { calls, fetch } = feed(pages, options.onServe)
  const job = {
    ...patchNotes,
    handler: (_data: unknown, ctx: JobContext) =>
      runPatchNoteFeed(ctx, options),
  }
  const jobId = randomUUID()
  let error: unknown
  let value: unknown
  try {
    value = await runJobOnce(job, runtimeFor(tx, fetch), {
      logger: silent,
      id: jobId,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  } catch (thrown) {
    error = thrown
  }
  const [row] = await tx
    .select()
    .from(ingestRuns)
    .where(eq(ingestRuns.jobId, jobId))
  return { calls, error, value, run: row }
}

async function storedDocs(tx: Db) {
  return tx
    .select()
    .from(docs)
    .where(eq(docs.source, 'poe-forum'))
    .orderBy(asc(docs.sourceKey))
}

async function snapshot(tx: Db) {
  return {
    docs: await storedDocs(tx),
    chunks: await tx.select().from(docChunks).orderBy(asc(docChunks.id)),
    versions: await tx
      .select()
      .from(gameVersions)
      .orderBy(asc(gameVersions.version)),
  }
}

describe('patch-notes feed job', () => {
  test('a run over the AC3 fixture stores only the PoE2 notes', async () => {
    await withRollback(db, async tx => {
      const { run: row, calls, error } = await run(tx, ac3Pages())
      expect(error).toBeUndefined()
      expect(calls).toEqual(['first', 'c2', 'c3'])
      expect((await storedDocs(tx)).map(doc => doc.sourceKey)).toEqual(
        POE2_NOTES,
      )
      const note = (await storedDocs(tx)).find(
        doc => doc.sourceKey === 'thread:4016665',
      )
      expect(note?.meta).toMatchObject({ postId: 26893395, via: 'gggtracker' })
      expect(row).toMatchObject({
        job: 'patch-notes',
        source: 'gggtracker',
        dataset: 'activity',
        status: 'succeeded',
      })
      const versions = await tx
        .select()
        .from(gameVersions)
        .orderBy(asc(gameVersions.version))
      expect(versions.map(v => [v.version, v.releasedAtEstimated])).toEqual([
        ['0.5.0', false],
        ['0.5.5', false],
      ])
    })
  })

  test('a reply to a thread opened before the floor is not stored', async () => {
    await withRollback(db, async tx => {
      await run(tx, ac3Pages())
      const keys = (await storedDocs(tx)).map(doc => doc.sourceKey)
      expect(keys).not.toContain(`thread:${String(FLOOR_THREAD_ID - 1)}`)
    })
  })

  test('every page read is put in the raw store and the run is logged with counts', async () => {
    await withRollback(db, async tx => {
      const { run: row } = await run(tx, ac3Pages())
      const raws = await tx
        .select()
        .from(rawObjects)
        .where(
          and(
            eq(rawObjects.source, 'gggtracker'),
            eq(rawObjects.dataset, 'activity'),
          ),
        )
      expect(raws).toHaveLength(3)
      const pageEvents = await tx
        .select()
        .from(ingestEvents)
        .where(
          and(
            eq(ingestEvents.runId, row?.id ?? ''),
            eq(ingestEvents.step, 'page'),
          ),
        )
        .orderBy(asc(ingestEvents.time), asc(ingestEvents.id))
      expect(pageEvents).toHaveLength(3)
      const hashes = pageEvents.map(
        event => (event.data as { hash: string }).hash,
      )
      expect(new Set(hashes)).toEqual(new Set(raws.map(raw => raw.hash)))
      expect(row?.rawHash).toBe(
        (
          pageEvents.find(event => (event.data as { page: number }).page === 1)
            ?.data as { hash: string }
        ).hash,
      )
      expect(row).toMatchObject({ fetched: 15, upserted: 4, skipped: 11 })
    })
  })

  test('a second run with nothing new writes no docs row', async () => {
    await withRollback(db, async tx => {
      await run(tx, ac3Pages())
      await tx.delete(ingestRuns)
      const before = await snapshot(tx)
      const { run: row, error } = await run(tx, ac3Pages())
      expect(error).toBeUndefined()
      expect(await snapshot(tx)).toEqual(before)
      expect(row?.upserted).toBe(0)
    })
  })

  test('the same post on two pages is stored once', async () => {
    await withRollback(db, async tx => {
      const pages = ac3Pages()
      pages.first = {
        activity: [...(pages.first as Page).activity, HOTFIX],
        next: 'c2',
      }
      await run(tx, pages)
      const rows = (await storedDocs(tx)).filter(
        doc => doc.sourceKey === 'thread:4013539',
      )
      expect(rows).toHaveLength(1)
    })
  })

  test('an edited post updates its row and chunks', async () => {
    await withRollback(db, async tx => {
      await run(tx, ac3Pages())
      await tx.delete(ingestRuns)
      const pages = ac3Pages()
      const edited = post(
        26893395,
        4016665,
        '0.5.5h Patch Notes',
        '2026-11-17T15:23:33-08:00',
        {
          body_html:
            '<h3>0.5.5h Patch Notes</h3><br/><ul><li>Edited body.</li></ul>',
        },
      )
      pages.first = {
        activity: (pages.first as Page).activity.map(item =>
          item === NOTE_55H ? edited : item,
        ),
        next: 'c2',
      }
      const { run: row } = await run(tx, pages)
      const note = (await storedDocs(tx)).find(
        doc => doc.sourceKey === 'thread:4016665',
      )
      expect(note?.body).toContain('Edited body.')
      const chunkText = (
        await tx
          .select()
          .from(docChunks)
          .where(eq(docChunks.docId, note?.id ?? ''))
      )
        .map(chunk => chunk.text)
        .join('\n')
      expect(chunkText).toContain('Edited body.')
      expect(row?.upserted).toBe(1)
    })
  })

  test('a failed page leaves stored notes untouched and fails naming gggtracker', async () => {
    await withRollback(db, async tx => {
      await run(tx, ac3Pages())
      const before = await snapshot(tx)
      await tx.delete(ingestRuns)
      const fresh = ac3Pages()
      const pages: Record<string, Served> = {
        ...fresh,
        first: {
          activity: [
            post(
              26893395,
              4016665,
              '0.5.5h Patch Notes',
              '2026-11-17T15:23:33-08:00',
              { body_html: '<p>Edited before the failure.</p>' },
            ),
            post(
              26900020,
              4016671,
              '0.5.5i Patch Notes',
              '2026-11-20T10:00:00-08:00',
            ),
          ],
          next: 'c2',
        },
        c2: new SourceResponseError({
          source: 'gggtracker',
          endpoint: 'activity',
          url: 'https://gggtracker.com/activity.json?next=c2',
          status: 500,
        }),
      }
      const { error, run: row } = await run(tx, pages)
      expect(error).toMatchObject({ name: 'SourceResponseError' })
      expect((error as Error).message).toContain('gggtracker')
      expect(row?.status).toBe('failed')
      expect(await snapshot(tx)).toEqual(before)
      const raws = await tx
        .select()
        .from(rawObjects)
        .where(eq(rawObjects.source, 'gggtracker'))
      expect(raws.length).toBeGreaterThanOrEqual(1)
    })
  })

  test('a page that fails the schema fails naming gggtracker', async () => {
    await withRollback(db, async tx => {
      const { error } = await run(tx, {
        first: new SourceSchemaError({
          source: 'gggtracker',
          endpoint: 'activity',
          url: 'https://gggtracker.com/activity.json',
          fetchedAt: new Date(0),
          cache: 'miss',
          issues: [
            { path: ['activity', 0, 'data', 'thread_id'], message: 'required' },
          ],
        }),
      })
      expect(error).toMatchObject({ name: 'SourceSchemaError' })
      expect((error as Error).message).toContain('gggtracker')
      expect(await storedDocs(tx)).toEqual([])
    })
  })

  test('J7: a later run stops after the page older than its last success minus 21 days', async () => {
    await withRollback(db, async tx => {
      const store = createRunStore(tx)
      const startedAt = new Date('2026-12-06T10:00:00Z')
      const runId = await store.open({
        jobId: randomUUID(),
        job: 'patch-notes',
        source: 'gggtracker',
        dataset: 'activity',
        trigger: 'cron',
        startedBy: null,
        params: {},
        attempt: 1,
        startedAt,
        expiresAt: new Date(startedAt.getTime() + 1_800_000),
      })
      await store.close(runId, {
        attempt: 1,
        status: 'succeeded',
        finishedAt: new Date(startedAt.getTime() + 60_000),
        counts: { fetched: 0, upserted: 0, deleted: 0, skipped: 0 },
        sourceVersion: null,
        rawHash: null,
        error: null,
      })
      const { calls } = await run(tx, ac3Pages())
      expect(calls).toEqual(['first', 'c2'])
    })
  })

  test('J8: the same cursor twice fails and writes nothing', async () => {
    await withRollback(db, async tx => {
      const { error } = await run(tx, {
        first: { activity: [NOTE_55H], next: 'c2' },
        c2: { activity: [HOTFIX], next: 'c2' },
      })
      expect(error).toMatchObject({ name: 'PatchNoteFeedError' })
      expect((error as Error).message).toContain('same cursor twice')
      expect(await storedDocs(tx)).toEqual([])
    })
  })

  test('J9: a feed that never reaches the window fails at the page cap and writes nothing', async () => {
    await withRollback(db, async tx => {
      const pages: Record<string, Page> = {
        first: { activity: [NOTE_55H], next: 'c2' },
        c2: { activity: [HOTFIX], next: 'c3' },
        c3: { activity: [NOTE_55], next: 'c4' },
      }
      const { error, calls } = await run(tx, pages, { maxPages: 3 })
      expect(error).toMatchObject({ name: 'PatchNoteFeedError' })
      expect((error as Error).message).toContain('passed 3 pages')
      expect(calls).toEqual(['first', 'c2', 'c3'])
      expect(await storedDocs(tx)).toEqual([])
    })
  })

  test('J12: a stop after page 1 fails before any doc is written', async () => {
    await withRollback(db, async tx => {
      const controller = new AbortController()
      const { error, calls } = await run(tx, ac3Pages(), {
        signal: controller.signal,
        onServe: () => {
          controller.abort()
        },
      })
      expect(error).toBeDefined()
      expect(calls).toEqual(['first'])
      expect(await storedDocs(tx)).toEqual([])
    })
  })

  test('J13: a refused confirmed date stores every note and fails the run naming the version', async () => {
    await withRollback(db, async tx => {
      await ensureGameVersion(tx, '0.5.4', {
        releasedAt: new Date('2026-09-10T00:00:00Z'),
        estimated: false,
        log: silent,
      })
      const { error, run: row } = await run(tx, ac3Pages())
      expect(error).toMatchObject({ name: 'PatchNoteVersionError' })
      expect((error as Error).message).toContain('0.5.5')
      expect((await storedDocs(tx)).map(doc => doc.sourceKey)).toEqual(
        POE2_NOTES,
      )
      expect(row?.status).toBe('failed')
    })
  })

  test('J14, J17: an opening post in the reply margin is stored and its reply is not', async () => {
    await withRollback(db, async tx => {
      const opening = post(
        26600000,
        3931500,
        '0.4.0l Patch Notes',
        '2026-04-28T10:00:00Z',
      )
      const reply = post(
        26610000,
        3931500,
        '0.4.0l Patch Notes',
        '2026-05-03T10:00:00Z',
      )
      await run(tx, {
        first: { activity: [reply, opening], next: 'c2' },
        c2: { activity: [BEFORE_FLOOR], next: 'c3' },
      })
      const [row] = await storedDocs(tx)
      expect(row?.sourceKey).toBe('thread:3931500')
      expect(row?.meta).toMatchObject({ postId: 26600000 })
    })
  })

  test('J15: a post on another host is skipped with a warning', async () => {
    await withRollback(db, async tx => {
      const ru = post(
        26893396,
        4016666,
        '0.5.5h Patch Notes',
        '2026-11-17T15:23:33-08:00',
        {
          host: 'ru.pathofexile.com',
        },
      )
      const { run: row } = await run(tx, {
        first: { activity: [ru], next: null },
      })
      expect(await storedDocs(tx)).toEqual([])
      const warnings = await tx
        .select()
        .from(ingestEvents)
        .where(
          and(
            eq(ingestEvents.runId, row?.id ?? ''),
            eq(ingestEvents.level, 'warn'),
            eq(ingestEvents.step, 'classify'),
          ),
        )
      expect(warnings.map(event => event.message)).toEqual([
        'post 26893396 skipped: host',
      ])
    })
  })
})

describe('patch-notes feed job over stored rows', () => {
  const quiet = {
    log: silent,
    run: { event: () => Promise.resolve(), protect: () => undefined },
  }

  async function paste(tx: Db, pinned: boolean) {
    const match = matchPatchNoteTitle('0.5.5h Patch Notes')
    if (match === null) throw new Error('title')
    await storePatchNote(
      tx,
      {
        threadId: 4016665,
        host: 'www.pathofexile.com',
        title: '0.5.5h Patch Notes',
        match,
        time: new Date('2026-11-17T23:23:33Z'),
        dateOnly: false,
        poster: null,
        postId: null,
        via: 'paste',
        forumId: null,
        forumName: null,
        pinned,
        format: 'markdown',
        body: 'Pasted text kept.',
        fetchedAt: new Date('2026-12-07T00:00:00Z'),
      },
      quiet,
    )
  }

  const note55h = async (tx: Db) =>
    (await storedDocs(tx)).find(doc => doc.sourceKey === 'thread:4016665')

  test('a run holding only a reply leaves the stored note as it is', async () => {
    await withRollback(db, async tx => {
      await run(tx, ac3Pages())
      await tx.delete(ingestRuns)
      const before = await note55h(tx)
      const reply = post(
        26893400,
        4016665,
        '0.5.5h Patch Notes',
        '2026-11-17T16:00:00-08:00',
        { body_html: '<p>Reply text.</p>' },
      )
      const { error } = await run(tx, {
        first: { activity: [reply], next: null },
      })
      expect(error).toBeUndefined()
      expect(await note55h(tx)).toEqual(before)
      expect((await note55h(tx))?.meta).toMatchObject({ postId: 26893395 })
    })
  })

  test('a pinned paste is left alone by the feed', async () => {
    await withRollback(db, async tx => {
      await paste(tx, true)
      const { error } = await run(tx, ac3Pages())
      expect(error).toBeUndefined()
      const row = await note55h(tx)
      expect(row?.meta).toMatchObject({ via: 'paste', pinned: true })
      expect(row?.body).toBe('Pasted text kept.')
    })
  })

  test('a plain paste is replaced by the feed note', async () => {
    await withRollback(db, async tx => {
      await paste(tx, false)
      await run(tx, ac3Pages())
      expect((await note55h(tx))?.meta).toMatchObject({
        via: 'gggtracker',
        postId: 26893395,
      })
    })
  })
})

describe('patch-notes feed job: one bad post', () => {
  const NOW = new Date('2026-12-07T12:00:00Z')
  const deep = `${'<div>'.repeat(4000)}x${'</div>'.repeat(4000)}`

  test('a note that cannot be stored does not stop the others, and the run fails naming it', async () => {
    await withRollback(db, async tx => {
      const bad = post(
        26880148,
        4013539,
        '0.5.5 Hotfix 10',
        '2026-11-09T17:13:10-08:00',
        {
          body_html: deep,
        },
      )
      const { error, run: row } = await run(
        tx,
        { first: { activity: [NOTE_55H, bad], next: null } },
        { now: NOW },
      )
      expect(error).toMatchObject({ name: 'PatchNoteStoreError' })
      expect((error as Error).message).toContain('26880148')
      expect((await storedDocs(tx)).map(doc => doc.sourceKey)).toEqual([
        'thread:4016665',
      ])
      expect(row?.status).toBe('failed')
      const errors = await tx
        .select()
        .from(ingestEvents)
        .where(
          and(
            eq(ingestEvents.runId, row?.id ?? ''),
            eq(ingestEvents.level, 'error'),
          ),
        )
      expect(errors.map(event => event.step)).toEqual(['store'])
    })
  })

  test('a body over the size cap is not stored and fails the run', async () => {
    await withRollback(db, async tx => {
      const huge = post(
        26880148,
        4013539,
        '0.5.5 Hotfix 10',
        '2026-11-09T17:13:10-08:00',
        {
          body_html: `<p>${'x'.repeat(1_000_001)}</p>`,
        },
      )
      const { error } = await run(
        tx,
        { first: { activity: [NOTE_55H, huge], next: null } },
        { now: NOW },
      )
      expect(error).toMatchObject({ name: 'PatchNoteStoreError' })
      expect((await storedDocs(tx)).map(doc => doc.sourceKey)).toEqual([
        'thread:4016665',
      ])
    })
  })

  test('control characters in a post are dropped before it is stored', async () => {
    await withRollback(db, async tx => {
      const dirty = post(
        26893395,
        4016665,
        '0.5.5h Patch Notes',
        '2026-11-17T15:23:33-08:00',
        {
          poster: 'Synthetic\u0000GGG',
          forum_name: 'Early Access Patch Notes\u0000',
          body_html: '<p>Text\u0000 here.</p>',
        },
      )
      const { error } = await run(
        tx,
        { first: { activity: [dirty], next: null } },
        { now: NOW },
      )
      expect(error).toBeUndefined()
      const [row] = await storedDocs(tx)
      expect(row?.author).toBe('SyntheticGGG')
      expect(row?.body).toBe('Text here.')
    })
  })

  test('a post dated outside 2024-12-01 to a day from now is skipped with a warning', async () => {
    await withRollback(db, async tx => {
      const future = post(
        26990000,
        4016672,
        '0.9.0 Patch Notes',
        '2030-01-01T00:00:00Z',
      )
      const past = post(
        26990001,
        4016673,
        '0.8.0 Patch Notes',
        '2024-01-01T00:00:00Z',
      )
      const { error, run: row } = await run(
        tx,
        { first: { activity: [future, NOTE_55H, past], next: null } },
        { now: NOW },
      )
      expect(error).toBeUndefined()
      expect((await storedDocs(tx)).map(doc => doc.sourceKey)).toEqual([
        'thread:4016665',
      ])
      const versions = await tx.select().from(gameVersions)
      expect(versions.map(v => v.version)).not.toContain('0.9.0')
      const warnings = await tx
        .select()
        .from(ingestEvents)
        .where(
          and(
            eq(ingestEvents.runId, row?.id ?? ''),
            eq(ingestEvents.level, 'warn'),
            eq(ingestEvents.step, 'classify'),
          ),
        )
      expect(warnings.map(event => event.message).sort()).toEqual([
        'post 26990000 skipped: time',
        'post 26990001 skipped: time',
      ])
    })
  })
})
