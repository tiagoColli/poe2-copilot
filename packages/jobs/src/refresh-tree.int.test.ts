import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createFileBlobBackend,
  createLogger,
  createRedactor,
  type Clock,
} from '@poe2/core'
import {
  readSnapshotEntries,
  type SnapshotFileEntry,
} from '@poe2/core/http-snapshots'
import {
  createDb,
  createRawStore,
  createRunStore,
  ensureGameVersion,
  ingestEvents,
  ingestRuns,
  migrateDatabase,
  rawObjects,
  refTreeEdges,
  refTreeNodes,
  gameVersions,
  type Db,
  type DbHandle,
} from '@poe2/db'
import {
  createScratchDatabase,
  DROP_DATABASE_MS,
  type ScratchDatabase,
} from '@poe2/db/testing'
import { createSources, rawRegistry, treeExport, treeTags } from '@poe2/sources'
import { replayClient, treeFixtureFiles } from '@poe2/sources/testing'
import { asc, eq } from 'drizzle-orm'
import type { Job as PgJob, JobResult } from 'pg-boss'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import type { JobRuntime } from './define.ts'
import { refreshTree } from './refresh-tree.ts'
import { runJobOnce, wrap } from './run.ts'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 })

const SHA = '1e9eb2d8c1946398c3aaaacfbaead5c75c0d1fa6'

type Endpoint = 'tags' | 'commit' | 'data'

type Env = { db: Db; runtime: Omit<JobRuntime, 'http' | 'sources'> }

let base: SnapshotFileEntry[]
const cleanups: (() => Promise<void>)[] = []

beforeAll(async () => {
  base = await readSnapshotEntries(treeFixtureFiles())
})

afterEach(async () => {
  const errors: unknown[] = []
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      await cleanup()
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length > 0) throw new AggregateError(errors, 'cleanup failed')
}, DROP_DATABASE_MS)

function endpointOf(entry: SnapshotFileEntry): Endpoint {
  const name = entry.file
    .split(/[\\/]/)
    .at(-1)
    ?.replace(/\.json$/, '')
  if (name === undefined) throw new Error(`no endpoint for ${entry.file}`)
  return name as Endpoint
}

type Edits = Partial<
  Record<Endpoint, { body?: (text: string) => string; status?: number }>
>

function filesWith(edits: Edits = {}): SnapshotFileEntry[] {
  return base.map(entry => {
    const edit = edits[endpointOf(entry)]
    const [response] = entry.snapshot.responses
    if (edit === undefined || response === undefined) return entry
    const text = Buffer.from(response.body, 'base64').toString('utf8')
    const body = edit.body === undefined ? text : edit.body(text)
    return {
      ...entry,
      snapshot: {
        ...entry.snapshot,
        responses: [
          {
            ...response,
            statusCode: edit.status ?? response.statusCode,
            body: Buffer.from(body).toString('base64'),
          },
        ],
      },
    }
  })
}

function editJson(edit: (data: TreeData) => void) {
  return (text: string) => {
    const data = JSON.parse(text) as TreeData
    edit(data)
    return JSON.stringify(data)
  }
}

type Nodes = Record<string, Record<string, unknown>>
type Edge = { from: number | string; to: number | string }
type TreeData = { nodes: Nodes; edges: Edge[] }

const tagsOf = (names: string[]) => ({
  body: () =>
    JSON.stringify(names.map(name => ({ name, commit: { sha: SHA } }))),
})

const editTree = (edit: (data: TreeData) => void) => ({
  body: editJson(edit),
})

async function setup(): Promise<Env> {
  const scratch: ScratchDatabase = await createScratchDatabase()
  cleanups.push(scratch.drop)
  await migrateDatabase(scratch.url)
  const handle: DbHandle = createDb(scratch.url)
  cleanups.push(handle.close)
  const root = await mkdtemp(join(tmpdir(), 'poe2-tree-raw-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const { db } = handle
  return {
    db,
    runtime: {
      db,
      rawStore: createRawStore({
        db,
        backend: createFileBlobBackend(root),
        registry: rawRegistry,
      }),
      runStore: createRunStore(db),
      redactor: createRedactor({}),
    },
  }
}

function skippingClock(): Clock {
  let now = Date.now()
  return {
    now: () => now,
    sleep: ms => {
      now += ms
      return Promise.resolve()
    },
  }
}

const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

function pgJob(): PgJob<unknown> {
  return {
    id: randomUUID(),
    name: refreshTree.name,
    data: {},
    expireInSeconds: 900,
    heartbeatSeconds: null,
    retryCount: 0,
    signal: new AbortController().signal,
  }
}

type Outcome =
  | { ok: true; results: JobResult[]; requested: string[] }
  | { ok: false; error: unknown; requested: string[] }

async function withClient<T>(
  env: Env,
  entries: SnapshotFileEntry[],
  use: (runtime: JobRuntime, requested: string[]) => Promise<T>,
): Promise<T> {
  const client = await replayClient(entries, {
    adapters: [treeTags, treeExport],
    clock: skippingClock(),
  })
  try {
    const sources = createSources(client.http)
    const requested: string[] = []
    const fetchRaw: typeof sources.fetchRaw = (adapter, endpoint, params) => {
      requested.push(`${adapter.name}/${endpoint}`)
      return sources.fetchRaw(adapter, endpoint, params)
    }
    const fetch: typeof sources.fetch = (adapter, endpoint, params) => {
      requested.push(`${adapter.name}/${endpoint}`)
      return sources.fetch(adapter, endpoint, params)
    }
    const runtime = {
      ...env.runtime,
      http: client.http,
      sources: { ...sources, fetch, fetchRaw },
    } as unknown as JobRuntime
    return await use(runtime, requested)
  } finally {
    await client.close()
  }
}

function runJob(
  env: Env,
  entries: SnapshotFileEntry[] = base,
): Promise<Outcome> {
  return withClient(env, entries, async (runtime, requested) =>
    wrap(
      refreshTree,
      logger,
      runtime,
    )([pgJob()]).then(
      results => ({ ok: true as const, results, requested }),
      (error: unknown) => ({ ok: false as const, error, requested }),
    ),
  )
}

async function runs(db: Db) {
  return db.select().from(ingestRuns).orderBy(asc(ingestRuns.startedAt))
}

async function lastRun(db: Db) {
  const run = (await runs(db)).at(-1)
  if (run === undefined) throw new Error('no run')
  return run
}

async function events(db: Db, runId: string) {
  return db
    .select()
    .from(ingestEvents)
    .where(eq(ingestEvents.runId, runId))
    .orderBy(asc(ingestEvents.time))
}

async function state(db: Db) {
  return {
    nodes: await db.select().from(refTreeNodes).orderBy(asc(refTreeNodes.id)),
    edges: await db.select().from(refTreeEdges).orderBy(asc(refTreeEdges.id)),
  }
}

function fixtureData(): TreeData {
  const entry = base.find(each => endpointOf(each) === 'data')
  const body = entry?.snapshot.responses[0]?.body ?? ''
  return JSON.parse(Buffer.from(body, 'base64').toString('utf8')) as TreeData
}

const nodeIds = async (db: Db) =>
  (await db.select({ id: refTreeNodes.nodeId }).from(refTreeNodes)).map(
    row => row.id,
  )

async function succeeded(env: Env, entries?: SnapshotFileEntry[]) {
  const outcome = await runJob(env, entries)
  expect(outcome).toMatchObject({ ok: true })
  return outcome
}

describe('refresh-tree', () => {
  test('a first run stores every node and edge of the export', async () => {
    const env = await setup()
    await succeeded(env)
    const data = fixtureData()
    const { nodes, edges } = await state(env.db)
    expect(nodes).toHaveLength(Object.keys(data.nodes).length)
    expect(edges).toHaveLength(data.edges.length)
    const run = await lastRun(env.db)
    expect(run).toMatchObject({
      status: 'succeeded',
      source: 'tree-export',
      sourceVersion: '0.5.2',
      fetched: nodes.length + edges.length,
      upserted: nodes.length + edges.length,
      deleted: 0,
    })
    expect(run.rawHash).toEqual(expect.any(String))
    const objects = await env.db.select().from(rawObjects)
    expect(objects).toMatchObject([
      { source: 'tree-export', dataset: 'data', label: '0.5.2' },
    ])
    const [version] = await env.db.select().from(gameVersions)
    expect(version).toMatchObject({
      version: '0.5.2',
      releasedAtEstimated: true,
    })
    expect(version?.releasedAt.toISOString()).toBe('2026-06-15T23:50:47.000Z')
    expect((await events(env.db, run.id)).map(event => event.step)).toEqual([
      'version',
      'import',
    ])
  })

  test('creates the tag’s game version with the commit date as an estimate', async () => {
    const env = await setup()
    await succeeded(env)
    const [version] = await env.db.select().from(gameVersions)
    expect(version).toMatchObject({
      version: '0.5.2',
      releasedAtEstimated: true,
    })
  })

  test('a second run of the same tag writes no row', async () => {
    const env = await setup()
    await succeeded(env)
    const before = await state(env.db)
    await succeeded(env)
    expect(await state(env.db)).toEqual(before)
    const run = await lastRun(env.db)
    expect(run).toMatchObject({ status: 'succeeded', sourceVersion: '0.5.2' })
    expect((await events(env.db, run.id)).map(e => e.message)).toContain(
      'no change',
    )
  })

  test('records the lag when a newer version is already known', async () => {
    const env = await setup()
    await ensureGameVersion(env.db, '0.5.5', {
      releasedAt: new Date('2026-11-19T00:00:00Z'),
      estimated: true,
      log: logger,
    })
    await succeeded(env)
    const run = await lastRun(env.db)
    const warn = (await events(env.db, run.id)).find(e => e.level === 'warn')
    expect(warn?.message).toBe('tree data is from 0.5.2; newest known 0.5.5')
  })

  test('records the lag even when the bytes did not change', async () => {
    const env = await setup()
    await succeeded(env)
    await ensureGameVersion(env.db, '1.0.0', {
      releasedAt: new Date('2026-12-01T00:00:00Z'),
      estimated: true,
      log: logger,
    })
    await succeeded(env)
    const run = await lastRun(env.db)
    const messages = (await events(env.db, run.id)).map(e => e.message)
    expect(messages).toContain('no change')
    expect(messages).toContain('tree data is from 0.5.2; newest known 1.0.0')
  })

  test('a new tag on the same bytes maps to its version and writes no row', async () => {
    const env = await setup()
    await succeeded(env)
    const before = await state(env.db)
    await succeeded(env, filesWith({ tags: tagsOf(['0.5.3', '0.5.2']) }))
    const run = await lastRun(env.db)
    expect(run.sourceVersion).toBe('0.5.3')
    expect((await events(env.db, run.id)).map(e => e.message)).toContain(
      'no change',
    )
    expect(await state(env.db)).toEqual(before)
    const versions = await env.db.select().from(gameVersions)
    expect(versions.map(row => row.version).sort()).toEqual(['0.5.2', '0.5.3'])
  })

  test('a changed export upserts the changed rows and deletes the missing ones', async () => {
    const env = await setup()
    await succeeded(env)
    const before = fixtureData()
    const gone = '1140'
    await succeeded(
      env,
      filesWith({
        data: editTree(data => {
          data.nodes['722'] = { ...data.nodes['722'], stats: ['changed'] }
          data.nodes = Object.fromEntries(
            Object.entries(data.nodes).filter(([id]) => id !== gone),
          )
          data.edges = data.edges.filter(
            edge => String(edge.from) !== gone && String(edge.to) !== gone,
          )
          data.nodes['999001'] = { name: 'New node', stats: [] }
          data.edges.push({ from: 722, to: 999001 })
        }),
      }),
    )
    const ids = await nodeIds(env.db)
    expect(ids).toContain('999001')
    expect(ids).not.toContain(gone)
    expect(ids).toHaveLength(Object.keys(before.nodes).length)
    const changed = await env.db
      .select()
      .from(refTreeNodes)
      .where(eq(refTreeNodes.nodeId, '722'))
    expect(changed[0]?.data).toMatchObject({ stats: ['changed'] })
    const edgeCount = (await env.db.select().from(refTreeEdges)).length
    const removed = before.edges.filter(
      edge => String(edge.from) === gone || String(edge.to) === gone,
    ).length
    expect(edgeCount).toBe(before.edges.length - removed + 1)
    const run = await lastRun(env.db)
    expect(run).toMatchObject({ upserted: 3, deleted: 1 + removed })
    const imported = (await events(env.db, run.id)).find(
      event => event.step === 'import',
    )
    expect(imported?.data).toEqual({
      nodes: { upserted: 2, deleted: 1 },
      edges: { upserted: 1, deleted: removed },
    })
  })

  test('a shape change fails the run as final, leaves the tables untouched and keeps the raw file', async () => {
    const env = await setup()
    await succeeded(env)
    const before = await state(env.db)
    const outcome = await runJob(
      env,
      filesWith({
        data: editTree(data => {
          data.nodes['18684'] = { ...data.nodes['18684'], stats: 'x' }
        }),
      }),
    )
    expect(outcome).toMatchObject({
      ok: true,
      results: [{ status: 'deadletter' }],
    })
    expect(await state(env.db)).toEqual(before)
    expect(await lastRun(env.db)).toMatchObject({ status: 'failed' })
    expect(await env.db.select().from(rawObjects)).toHaveLength(2)
  })

  test('the same bytes as a failed run are parsed again, not skipped as no change', async () => {
    const env = await setup()
    await succeeded(env)
    const before = await state(env.db)
    const bad = filesWith({
      data: editTree(data => {
        data.nodes['18684'] = { ...data.nodes['18684'], stats: 'x' }
      }),
    })
    await runJob(env, bad)
    const outcome = await runJob(env, bad)
    expect(outcome).toMatchObject({
      ok: true,
      results: [{ status: 'deadletter' }],
    })
    const run = await lastRun(env.db)
    expect(run).toMatchObject({ status: 'failed' })
    expect((await events(env.db, run.id)).map(e => e.message)).not.toContain(
      'no change',
    )
    expect(await state(env.db)).toEqual(before)
  })

  test('a 404 on the export is retried, not final, and writes nothing', async () => {
    const env = await setup()
    const outcome = await runJob(env, filesWith({ data: { status: 404 } }))
    expect(outcome).toMatchObject({
      ok: false,
      error: {
        name: 'SourceResponseError',
        code: 'POE2_SOURCE_RESPONSE',
        final: false,
      },
      requested: ['tree-tags/tags', 'tree-export/data'],
    })
    expect((await state(env.db)).nodes).toHaveLength(0)
    expect(await lastRun(env.db)).toMatchObject({ status: 'failed' })
  })

  test('tags with no version fail as final before anything else is fetched', async () => {
    const env = await setup()
    const outcome = await runJob(env, filesWith({ tags: tagsOf(['latest']) }))
    expect(outcome).toMatchObject({
      ok: true,
      results: [{ status: 'deadletter' }],
    })
    expect(outcome.requested).toEqual(['tree-tags/tags'])
    const run = await lastRun(env.db)
    expect(run).toMatchObject({ status: 'failed' })
    expect(JSON.stringify(run.error)).toContain(
      'tree tags: no version tag among: latest',
    )
  })

  test('a full page of tags warns that the list may be cut and imports the newest', async () => {
    const env = await setup()
    const junk = Array.from({ length: 99 }, (_, i) => `junk-${String(i)}`)
    await succeeded(env, filesWith({ tags: tagsOf([...junk, '0.5.2']) }))
    const run = await lastRun(env.db)
    const messages = (await events(env.db, run.id)).map(e => e.message)
    expect(messages).toContain('tags list may be cut at 100')
    expect(run.sourceVersion).toBe('0.5.2')
  })

  test('tied tags import the newest by build and letter, read by its commit', async () => {
    const env = await setup()
    await succeeded(
      env,
      filesWith({ tags: tagsOf(['1.0.0', '1.0.0b', '1.0.0.1']) }),
    )
    expect(await lastRun(env.db)).toMatchObject({ sourceVersion: '1.0.0.1' })
  })

  test('runs alone through runJobOnce', async () => {
    const env = await setup()
    await withClient(env, base, runtime =>
      runJobOnce(refreshTree, runtime, {
        logger,
        data: { _run: { trigger: 'cli', by: 'test' } },
      }),
    )
    expect(await lastRun(env.db)).toMatchObject({
      status: 'succeeded',
      trigger: 'cli',
      startedBy: 'test',
    })
    expect((await state(env.db)).nodes.length).toBeGreaterThan(0)
  })
})
