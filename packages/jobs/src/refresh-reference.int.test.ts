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
  gameVersions,
  importCurrent,
  ingestEvents,
  ingestRuns,
  migrateDatabase,
  rawObjects,
  refMods,
  statBridge,
  type Db,
  type DbHandle,
  type RefTable,
} from '@poe2/db'
import {
  createScratchDatabase,
  DROP_DATABASE_MS,
  type ScratchDatabase,
} from '@poe2/db/testing'
import { createSources, rawRegistry, repoe, repoeDatasets } from '@poe2/sources'
import { replayClient, repoeFixtureFiles } from '@poe2/sources/testing'
import { asc, eq, isNull } from 'drizzle-orm'
import type { Job as PgJob, JobResult } from 'pg-boss'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import type { JobRuntime } from './define.ts'
import { refreshReference } from './refresh-reference.ts'
import { repoeTables } from './repoe-rows.ts'
import { wrap } from './run.ts'
import { trade2FixtureData } from './test-trade2-fixtures.ts'
import { trade2Rows, trade2Tables } from './trade2-rows.ts'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 })

const LAST_MODIFIED = new Date('2026-11-19T02:14:59Z')

type Endpoint = 'index' | (typeof repoeDatasets)[number]

type Env = {
  db: Db
  runtime: Omit<JobRuntime, 'http' | 'sources'>
}

let base: SnapshotFileEntry[]
const cleanups: (() => Promise<void>)[] = []

beforeAll(async () => {
  base = await readSnapshotEntries(repoeFixtureFiles())
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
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

/** The recorded export, with some files changed. */
function exportWith(edits: Edits = {}): SnapshotFileEntry[] {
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

function editJson(edit: (data: Record<string, unknown>) => void) {
  return (text: string) => {
    const data = JSON.parse(text) as Record<string, unknown>
    edit(data)
    return JSON.stringify(data)
  }
}

const relabel = (label: string) => (html: string) =>
  html.replaceAll('PoE2 version 0.5.5.10', `PoE2 version ${label}`)

function exportB(): SnapshotFileEntry[] {
  return exportWith({
    index: { body: relabel('0.5.5.11') },
    mods: {
      body: editJson(mods => {
        const life = mods['IncreasedLife13'] as Record<string, unknown>
        mods['IncreasedLife13'] = { ...life, required_level: 81 }
        delete mods['LifeLeech1']
        mods['NewIn0551'] = { ...life, type: 'NewIn0551' }
      }),
    },
  })
}

async function setup(): Promise<Env> {
  const scratch: ScratchDatabase = await createScratchDatabase()
  cleanups.push(scratch.drop)
  await migrateDatabase(scratch.url)
  const handle: DbHandle = createDb(scratch.url)
  cleanups.push(handle.close)
  const root = await mkdtemp(join(tmpdir(), 'poe2-refresh-raw-'))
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

function pgJob(signal: AbortSignal): PgJob<unknown> {
  return {
    id: randomUUID(),
    name: refreshReference.name,
    data: {},
    expireInSeconds: 900,
    heartbeatSeconds: null,
    retryCount: 0,
    signal,
  }
}

type Outcome =
  | { ok: true; results: JobResult[]; cacheSize: number }
  | { ok: false; error: unknown; cacheSize: number }

/** One run of the job, on a fresh replay client over `entries`. */
async function runJob(
  env: Env,
  entries: SnapshotFileEntry[] = base,
  { expireAt }: { expireAt?: Endpoint } = {},
): Promise<Outcome> {
  const client = await replayClient(entries, {
    adapters: [repoe],
    clock: skippingClock(),
  })
  const expiry = new AbortController()
  try {
    const sources = createSources(client.http)
    const fetchRaw: typeof sources.fetchRaw = (adapter, endpoint, params) => {
      if (endpoint === expireAt) expiry.abort(new Error('the job expired'))
      return sources.fetchRaw(adapter, endpoint, params)
    }
    const runtime = {
      ...env.runtime,
      http: client.http,
      sources: { ...sources, fetchRaw },
    } as unknown as JobRuntime
    const logger = createLogger({
      level: 'silent',
      nodeEnv: 'test',
      secrets: {},
    })
    const handler = wrap(refreshReference, logger, runtime)
    return await handler([pgJob(expiry.signal)]).then(
      results => ({
        ok: true as const,
        results,
        cacheSize: client.cacheStore.size(),
      }),
      (error: unknown) => ({
        ok: false as const,
        error,
        cacheSize: client.cacheStore.size(),
      }),
    )
  } finally {
    await client.close()
  }
}

async function parents(db: Db) {
  return db
    .select()
    .from(ingestRuns)
    .where(isNull(ingestRuns.parentRunId))
    .orderBy(asc(ingestRuns.startedAt))
}

async function childrenOf(db: Db, runId: string) {
  const rows = await db
    .select()
    .from(ingestRuns)
    .where(eq(ingestRuns.parentRunId, runId))
  return new Map(rows.map(row => [row.dataset ?? '', row]))
}

async function eventsOf(db: Db, runId: string) {
  return db
    .select()
    .from(ingestEvents)
    .where(eq(ingestEvents.runId, runId))
    .orderBy(asc(ingestEvents.time))
}

async function lastRun(db: Db) {
  const run = (await parents(db)).at(-1)
  if (run === undefined) throw new Error('no run')
  return { run, children: await childrenOf(db, run.id) }
}

async function refState(db: Db) {
  const state: Record<string, unknown[]> = {}
  for (const dataset of repoeDatasets) {
    const table: RefTable = repoeTables[dataset]
    state[dataset] = await db.select().from(table).orderBy(asc(table.id))
  }
  return state
}

async function messagesOf(db: Db, runId: string | undefined) {
  return (await eventsOf(db, runId ?? '')).map(event => event.message)
}

const nulMods = () =>
  exportWith({
    mods: {
      body: editJson(mods => {
        mods['IncreasedLife13'] = {
          ...(mods['IncreasedLife13'] as object),
          text: 'nul \u0000 here',
        }
      }),
    },
  })

async function modIds(db: Db) {
  return (await db.select({ modId: refMods.modId }).from(refMods)).map(
    row => row.modId,
  )
}

const fixtureCount = (endpoint: Endpoint) => {
  const entry = base.find(each => endpointOf(each) === endpoint)
  const body = entry?.snapshot.responses[0]?.body ?? ''
  const data = JSON.parse(Buffer.from(body, 'base64').toString('utf8')) as
    unknown[] | Record<string, unknown>
  return Array.isArray(data) ? data.length : Object.keys(data).length
}

describe('refresh-reference', () => {
  test('a first run imports all 14 datasets, each in its own child run with its counts', async () => {
    const env = await setup()
    const outcome = await runJob(env)
    expect(outcome).toMatchObject({ ok: true })
    const { run, children } = await lastRun(env.db)
    expect(run).toMatchObject({
      status: 'succeeded',
      source: 'repoe',
      sourceVersion: '0.5.5.10',
    })
    expect([...children.keys()].sort()).toEqual(
      ['index', ...repoeDatasets, 'stat_bridge'].sort(),
    )
    for (const child of children.values()) {
      expect(child, child.dataset ?? '').toMatchObject({
        status: 'succeeded',
        sourceVersion: '0.5.5.10',
      })
      if (child.dataset !== 'stat_bridge') {
        expect(child.rawHash).toMatch(/^[0-9a-f]{64}$/)
      }
    }
    const state = await refState(env.db)
    for (const dataset of repoeDatasets) {
      const child = children.get(dataset)
      const stored = state[dataset]?.length ?? 0
      expect(stored, dataset).toBeGreaterThan(0)
      expect(child, dataset).toMatchObject({
        fetched: stored + (child?.skipped ?? 0),
        upserted: stored,
        deleted: 0,
      })
      if (dataset !== 'mods_by_base') {
        expect(child?.fetched, dataset).toBe(fixtureCount(dataset))
      }
    }
    expect(children.get('mods')).toMatchObject({ skipped: 0 })
    expect(children.get('stat_translations')).toMatchObject({ skipped: 1 })
  })

  test('the run and every child carry the label 0.5.5.10 and game_versions has 0.5.5, estimated, dated the index page’s Last-Modified', async () => {
    const env = await setup()
    await runJob(env)
    expect(
      await env.db
        .select({
          version: gameVersions.version,
          releasedAt: gameVersions.releasedAt,
          releasedAtEstimated: gameVersions.releasedAtEstimated,
        })
        .from(gameVersions),
    ).toEqual([
      {
        version: '0.5.5',
        releasedAt: LAST_MODIFIED,
        releasedAtEstimated: true,
      },
    ])
  })

  test('a run leaves the response cache empty', async () => {
    const env = await setup()
    const outcome = await runJob(env)
    expect(outcome.cacheSize).toBe(0)
  })

  test('a second run with the same export ends every dataset with no change and 0 upserted, 0 deleted', async () => {
    const env = await setup()
    await runJob(env)
    const before = await refState(env.db)
    expect(await runJob(env)).toMatchObject({ ok: true })
    const { run, children } = await lastRun(env.db)
    expect(run.status).toBe('succeeded')
    for (const dataset of repoeDatasets) {
      const child = children.get(dataset)
      expect(child, dataset).toMatchObject({
        status: 'succeeded',
        upserted: 0,
        deleted: 0,
      })
      const noChange = (await eventsOf(env.db, child?.id ?? '')).find(
        event => event.message === 'no change',
      )
      expect(noChange?.data, dataset).toEqual({ rawHash: child?.rawHash })
    }
    expect(await refState(env.db)).toEqual(before)
    const versionEvent = (
      await eventsOf(env.db, children.get('index')?.id ?? '')
    ).find(event => event.step === 'version')
    expect(versionEvent?.data).toMatchObject({ outcome: 'unchanged' })
  })

  test('a no-change dataset still records its raw hash and label', async () => {
    const env = await setup()
    await runJob(env)
    const first = await lastRun(env.db)
    await runJob(env)
    const second = await lastRun(env.db)
    for (const dataset of repoeDatasets) {
      expect(second.children.get(dataset), dataset).toMatchObject({
        rawHash: first.children.get(dataset)?.rawHash,
        sourceVersion: '0.5.5.10',
      })
    }
  })

  test('importing export B after A replaces the data and the two runs record 0.5.5.10 and 0.5.5.11', async () => {
    const env = await setup()
    await runJob(env)
    expect(await runJob(env, exportB())).toMatchObject({ ok: true })
    const ids = await modIds(env.db)
    expect(ids).toContain('NewIn0551')
    expect(ids).not.toContain('LifeLeech1')
    const [life] = await env.db
      .select({ data: refMods.data })
      .from(refMods)
      .where(eq(refMods.modId, 'IncreasedLife13'))
    expect(life?.data).toMatchObject({ required_level: 81 })
    const runs = await parents(env.db)
    expect(runs.map(run => run.sourceVersion)).toEqual(['0.5.5.10', '0.5.5.11'])
    const second = await childrenOf(env.db, runs[1]?.id ?? '')
    expect(second.get('mods')).toMatchObject({
      sourceVersion: '0.5.5.11',
      upserted: 2,
      deleted: 1,
    })
    expect(second.get('base_items')).toMatchObject({
      sourceVersion: '0.5.5.11',
      upserted: 0,
    })
  })

  test('only the label changing leaves every dataset with no change and the new label', async () => {
    const env = await setup()
    await runJob(env)
    await runJob(env, exportWith({ index: { body: relabel('0.5.5.11') } }))
    const { run, children } = await lastRun(env.db)
    expect(run.sourceVersion).toBe('0.5.5.11')
    for (const dataset of repoeDatasets) {
      const child = children.get(dataset)
      expect(child, dataset).toMatchObject({
        sourceVersion: '0.5.5.11',
        upserted: 0,
      })
      expect(
        (await eventsOf(env.db, child?.id ?? '')).map(event => event.message),
      ).toContain('no change')
    }
  })

  test('an empty mods leaves ref_mods untouched, the other datasets import, and the job fails naming mods', async () => {
    const env = await setup()
    await runJob(env)
    const before = await refState(env.db)
    const outcome = await runJob(
      env,
      exportWith({ mods: { body: () => '{}' } }),
    )
    expect(outcome).toMatchObject({
      ok: true,
      results: [
        {
          status: 'deadletter',
          output: {
            message: expect.stringContaining(
              'refresh-reference failed for mods',
            ) as string,
          },
        },
      ],
    })
    const { run, children } = await lastRun(env.db)
    expect(run.status).toBe('failed')
    expect(children.get('mods')).toMatchObject({
      status: 'failed',
      error: {
        name: 'SourceSchemaError',
        message: expect.stringContaining('no records') as string,
      },
    })
    for (const dataset of repoeDatasets.filter(name => name !== 'mods')) {
      expect(children.get(dataset)?.status, dataset).toBe('succeeded')
    }
    expect(await refState(env.db)).toEqual(before)
  })

  test('a truncated body fails that dataset only and leaves its table as it was', async () => {
    const env = await setup()
    await runJob(env)
    const before = await refState(env.db)
    expect(before['stats_by_file']).not.toEqual([])
    const outcome = await runJob(
      env,
      exportWith({
        stats_by_file: { body: text => text.slice(0, text.length / 2) },
      }),
    )
    expect(outcome).toMatchObject({
      ok: true,
      results: [{ status: 'deadletter' }],
    })
    const { children } = await lastRun(env.db)
    expect(children.get('stats_by_file')).toMatchObject({
      status: 'failed',
      error: {
        message: expect.stringContaining('body is not valid JSON') as string,
      },
    })
    expect(children.get('mods')?.status).toBe('succeeded')
    expect(await refState(env.db)).toEqual(before)
  })

  test('a schema drift fails the job without a retry, leaves the tables as they were, and the drifted file is still in the raw store', async () => {
    const env = await setup()
    await runJob(env)
    const before = await refState(env.db)
    const outcome = await runJob(
      env,
      exportWith({
        mods: {
          body: editJson(mods => {
            mods['IncreasedLife13'] = {
              ...(mods['IncreasedLife13'] as object),
              required_level: '80',
            }
          }),
        },
      }),
    )
    expect(outcome).toMatchObject({
      ok: true,
      results: [
        {
          status: 'deadletter',
          output: {
            message: expect.stringContaining(
              'IncreasedLife13.required_level',
            ) as string,
          },
        },
      ],
    })
    const { children } = await lastRun(env.db)
    const modsHash = children.get('mods')?.rawHash
    expect(modsHash).toMatch(/^[0-9a-f]{64}$/)
    expect(
      await env.db
        .select({ dataset: rawObjects.dataset, label: rawObjects.label })
        .from(rawObjects)
        .where(eq(rawObjects.hash, modsHash ?? '')),
    ).toEqual([{ dataset: 'mods', label: '0.5.5.10' }])
    expect(await refState(env.db)).toEqual(before)
  })

  test('mods answering 500 is a plain error, so pg-boss retries the job, and the tables stay as they were', async () => {
    const env = await setup()
    await runJob(env)
    const before = await refState(env.db)
    const outcome = await runJob(env, exportWith({ mods: { status: 500 } }))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect((outcome.error as Error).message).toContain(
        'refresh-reference failed for mods',
      )
    }
    const { children } = await lastRun(env.db)
    expect(children.get('mods')?.status).toBe('failed')
    expect(children.get('uniques')?.status).toBe('succeeded')
    expect(await refState(env.db)).toEqual(before)
  })

  test('an index page without a label fails the job before any dataset', async () => {
    const env = await setup()
    const outcome = await runJob(
      env,
      exportWith({
        index: { body: html => html.replaceAll('PoE2 version', 'RePoE') },
      }),
    )
    expect(outcome).toMatchObject({
      ok: true,
      results: [
        {
          status: 'deadletter',
          output: {
            message: expect.stringContaining('no version label') as string,
          },
        },
      ],
    })
    const { children } = await lastRun(env.db)
    expect([...children.keys()]).toEqual(['index'])
    expect(children.get('index')?.status).toBe('failed')
    expect(await modIds(env.db)).toEqual([])
    expect(await env.db.select().from(gameVersions)).toEqual([])
    expect(
      await env.db
        .select({ dataset: rawObjects.dataset, label: rawObjects.label })
        .from(rawObjects),
    ).toEqual([{ dataset: 'index', label: null }])
  })

  test('the same bytes as the last stored file after a failed run are parsed again', async () => {
    const env = await setup()
    const nul = nulMods()
    expect(await runJob(env, nul)).toMatchObject({ ok: false })
    const first = await lastRun(env.db)
    expect(first.children.get('mods')?.status).toBe('failed')
    expect(await runJob(env, nul)).toMatchObject({ ok: false })
    const second = await lastRun(env.db)
    const mods = second.children.get('mods')
    expect(mods).toMatchObject({
      status: 'failed',
      rawHash: first.children.get('mods')?.rawHash,
      error: { message: expect.stringContaining('failed at chunk') as string },
    })
    expect(
      (await eventsOf(env.db, mods?.id ?? '')).map(event => event.message),
    ).not.toContain('no change')
  })

  test('after a success, a failed file is parsed on every run, and the successful file coming back is no change', async () => {
    const env = await setup()
    await runJob(env)
    const imported = await refState(env.db)
    const success = (await lastRun(env.db)).children.get('mods')
    const nul = nulMods()
    for (const attempt of [1, 2]) {
      expect(
        await runJob(env, nul),
        `attempt ${String(attempt)}`,
      ).toMatchObject({ ok: false })
      const mods = (await lastRun(env.db)).children.get('mods')
      expect(mods?.status).toBe('failed')
      expect(mods?.rawHash).not.toBe(success?.rawHash)
      expect(await messagesOf(env.db, mods?.id)).not.toContain('no change')
    }
    expect(await runJob(env)).toMatchObject({ ok: true })
    const back = (await lastRun(env.db)).children.get('mods')
    expect(back).toMatchObject({
      status: 'succeeded',
      rawHash: success?.rawHash,
      upserted: 0,
    })
    expect(await messagesOf(env.db, back?.id)).toContain('no change')
    expect(await refState(env.db)).toEqual(imported)
  })

  test('a job that expires starts no further dataset', async () => {
    const env = await setup()
    const [first, second, third] = repoeDatasets
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error('expected three datasets')
    }
    await runJob(env, base, { expireAt: second })
    const { run, children } = await lastRun(env.db)
    expect(run.status).toBe('expired')
    expect([...children.keys()].sort()).toEqual(['index', first, second].sort())
    expect((await refState(env.db))[third]).toEqual([])
  })
  test('a RePoE import ends with a stat_bridge child run that rebuilds the bridge', async () => {
    const env = await setup()
    const trade2 = await trade2FixtureData()
    await importCurrent(
      env.db,
      trade2Tables.stats,
      trade2Rows.stats(trade2.stats).rows,
    )
    expect(await runJob(env)).toMatchObject({ ok: true })
    const { run, children } = await lastRun(env.db)
    expect(run.status).toBe('succeeded')
    const rows = await env.db.select().from(statBridge)
    const linked = rows.filter(row => row.method === 'listed')
    expect(linked.length).toBeGreaterThan(0)
    expect(rows).toContainEqual(
      expect.objectContaining({
        tradeStatId: 'explicit.stat_3299347043',
        repoeStatIds: 'base_maximum_life',
        method: 'listed',
      }),
    )
    expect(children.get('stat_bridge')).toMatchObject({
      status: 'succeeded',
      sourceVersion: '0.5.5.10',
      fetched: rows.length,
      upserted: rows.length,
    })
  })

  test('with no trade2 stats the bridge is skipped with a warning and left as it was', async () => {
    const env = await setup()
    expect(await runJob(env)).toMatchObject({ ok: true })
    const { run, children } = await lastRun(env.db)
    expect(run.status).toBe('succeeded')
    expect(await messagesOf(env.db, children.get('stat_bridge')?.id)).toEqual([
      'stat bridge not rebuilt: no-trade-stats',
    ])
    expect(await env.db.select().from(statBridge)).toEqual([])
  })
  test('a dataset that fails still rebuilds the bridge, and the job still fails', async () => {
    const env = await setup()
    const trade2 = await trade2FixtureData()
    await importCurrent(
      env.db,
      trade2Tables.stats,
      trade2Rows.stats(trade2.stats).rows,
    )
    expect(await runJob(env, nulMods())).toMatchObject({ ok: false })
    const { run, children } = await lastRun(env.db)
    expect(run.status).toBe('failed')
    expect(children.get('mods')?.status).toBe('failed')
    expect(children.get('stat_bridge')).toMatchObject({ status: 'succeeded' })
    expect((await env.db.select().from(statBridge)).length).toBeGreaterThan(0)
  })
})
