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
  ingestEvents,
  importCurrent,
  ingestRuns,
  migrateDatabase,
  rawObjects,
  statBridge,
  tradeFilters,
  tradeItems,
  tradeStatic,
  tradeStats,
  type Db,
  type DbHandle,
  type RefTable,
} from '@poe2/db'
import { createScratchDatabase, type ScratchDatabase } from '@poe2/db/testing'
import {
  createSources,
  rawRegistry,
  trade2Data,
  trade2DataDatasets,
  type Trade2DataDataset,
} from '@poe2/sources'
import { replayClient, trade2DataFixtureFiles } from '@poe2/sources/testing'
import { asc, eq, isNull } from 'drizzle-orm'
import type { Job as PgJob, JobResult } from 'pg-boss'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import type { JobRuntime } from './define.ts'
import { repoeRows, repoeTables } from './repoe-rows.ts'
import { wrap } from './run.ts'
import { repoeFixtureData } from './test-repoe-fixtures.ts'
import {
  trade2FixtureData,
  type Trade2FixtureData,
} from './test-trade2-fixtures.ts'
import { trade2Reference } from './trade2-reference.ts'
import { trade2Rows, trade2Tables } from './trade2-rows.ts'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 })

type Env = {
  db: Db
  runtime: Omit<JobRuntime, 'http' | 'sources'>
}

type Group = { id: string; entries: Record<string, unknown>[] }

let base: SnapshotFileEntry[]
let fixture: Trade2FixtureData
const cleanups: (() => Promise<void>)[] = []

beforeAll(async () => {
  base = await readSnapshotEntries(trade2DataFixtureFiles())
  fixture = await trade2FixtureData()
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function endpointOf(entry: SnapshotFileEntry): Trade2DataDataset {
  const name = entry.file
    .split(/[\\/]/)
    .at(-1)
    ?.replace(/\.json$/, '')
  if (name === undefined) throw new Error(`no endpoint for ${entry.file}`)
  return name as Trade2DataDataset
}

type Edits = Partial<
  Record<
    Trade2DataDataset,
    { body?: (text: string) => string; status?: number }
  >
>

/** The recorded bodies, with some changed. */
function bodiesWith(edits: Edits = {}): SnapshotFileEntry[] {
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

function editGroups(edit: (groups: Group[]) => void) {
  return (text: string) => {
    const data = JSON.parse(text) as { result: Group[] }
    edit(data.result)
    return JSON.stringify(data)
  }
}

function groupNamed(groups: Group[], id: string): Group {
  const group = groups.find(each => each.id === id)
  if (group === undefined) throw new Error(`no group ${id}`)
  return group
}

const driftedItems = () =>
  bodiesWith({
    items: {
      body: editGroups(groups => {
        const [first] = groups[0]?.entries ?? []
        if (first === undefined) throw new Error('no item')
        first['type'] = 5
      }),
    },
  })

async function setup(
  versions: [string, string][] = [['0.5.5', '2026-09-02T00:00:00Z']],
): Promise<Env> {
  const scratch: ScratchDatabase = await createScratchDatabase()
  cleanups.push(scratch.drop)
  await migrateDatabase(scratch.url)
  const handle: DbHandle = createDb(scratch.url)
  cleanups.push(handle.close)
  const root = await mkdtemp(join(tmpdir(), 'poe2-trade2-raw-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const { db } = handle
  for (const [version, releasedAt] of versions) {
    await db
      .insert(gameVersions)
      .values({ version, releasedAt: new Date(releasedAt) })
  }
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

function pgJob(signal: AbortSignal, data: object): PgJob<unknown> {
  return {
    id: randomUUID(),
    name: trade2Reference.name,
    data,
    expireInSeconds: 900,
    heartbeatSeconds: null,
    retryCount: 0,
    signal,
  }
}

type Outcome = (
  { ok: true; results: JobResult[] } | { ok: false; error: unknown }
) & { cacheSize: number; fetched: string[] }

type RunOptions = {
  data?: { gameVersion?: string }
  expireAt?: Trade2DataDataset
  hosted?: boolean
}

/** One run of the job, on a fresh replay client over `entries`. */
async function runJob(
  env: Env,
  entries: SnapshotFileEntry[] = base,
  { data = {}, expireAt, hosted = false }: RunOptions = {},
): Promise<Outcome> {
  const client = await replayClient(entries, {
    adapters: [trade2Data],
    clock: skippingClock(),
  })
  const expiry = new AbortController()
  const fetched: string[] = []
  try {
    const sources = createSources(client.http, { hosted })
    const fetchRaw: typeof sources.fetchRaw = (adapter, endpoint, params) => {
      fetched.push(endpoint)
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
    const handler = wrap(trade2Reference, logger, runtime)
    return await handler([pgJob(expiry.signal, data)]).then(
      results => ({
        ok: true as const,
        results,
        cacheSize: client.cacheStore.size(),
        fetched,
      }),
      (error: unknown) => ({
        ok: false as const,
        error,
        cacheSize: client.cacheStore.size(),
        fetched,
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

async function messagesOf(db: Db, runId: string | undefined) {
  const events = await db
    .select()
    .from(ingestEvents)
    .where(eq(ingestEvents.runId, runId ?? ''))
    .orderBy(asc(ingestEvents.time))
  return events.map(event => event.message)
}

async function lastRun(db: Db) {
  const run = (await parents(db)).at(-1)
  if (run === undefined) throw new Error('no run')
  return { run, children: await childrenOf(db, run.id) }
}

async function refState(db: Db) {
  const state = {} as Record<Trade2DataDataset, Record<string, unknown>[]>
  for (const dataset of trade2DataDatasets) {
    const table: RefTable = trade2Tables[dataset]
    state[dataset] = await db.select().from(table).orderBy(asc(table.id))
  }
  return state
}

function expectedRows() {
  return {
    stats: trade2Rows.stats(fixture.stats),
    items: trade2Rows.items(fixture.items),
    static: trade2Rows.static(fixture.static),
    filters: trade2Rows.filters(fixture.filters),
  }
}

function fixtureEntryCounts(): Record<Trade2DataDataset, number> {
  const entries = <G>(groups: G[], of: (group: G) => unknown[]) =>
    groups.flatMap(of)
  return {
    stats: entries(fixture.stats.result, group => group.entries).length,
    items: entries(fixture.items.result, group => group.entries).length,
    static: fixture.static.result
      .flatMap(group => group.entries)
      .filter(entry => entry.id !== 'sep').length,
    filters: entries(fixture.filters.result, group => group.filters).length,
  }
}

const NOT_KEYS = new Set([
  'id',
  'data',
  'group',
  'entry',
  'createdAt',
  'updatedAt',
])

function keyOf(row: object): string {
  return JSON.stringify(
    Object.entries(row).filter(([name]) => !NOT_KEYS.has(name)),
  )
}

function sortedByKey<R extends object>(rows: readonly R[]): R[] {
  return [...rows].sort((a, b) => keyOf(a).localeCompare(keyOf(b)))
}

function writtenFields(row: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(row).filter(
      ([name]) => !['id', 'createdAt', 'updatedAt'].includes(name),
    ),
  )
}

function asHelperRow({
  data,
  ...keys
}: {
  data: { group: unknown; entry: unknown }
}) {
  return { ...keys, group: data.group, entry: data.entry }
}

const errorOf = (child: { error: unknown } | undefined) =>
  child?.error as { name: string; message: string } | undefined

async function loadRepoe(db: Db): Promise<void> {
  const repoe = await repoeFixtureData()
  await importCurrent(
    db,
    repoeTables.stat_translations,
    repoeRows.stat_translations(repoe.stat_translations).rows,
  )
  await importCurrent(db, repoeTables.mods, repoeRows.mods(repoe.mods).rows)
}

async function bridgeEvents(db: Db, runId: string | undefined) {
  return db
    .select()
    .from(ingestEvents)
    .where(eq(ingestEvents.runId, runId ?? ''))
    .orderBy(asc(ingestEvents.time))
}

describe('trade2-reference', () => {
  test('J1: a first run imports the 4 datasets, each in its own child run, with the counts the rows give', async () => {
    const env = await setup()
    expect(await runJob(env)).toMatchObject({ ok: true })
    const { run, children } = await lastRun(env.db)
    expect(run).toMatchObject({ status: 'succeeded', source: 'trade2-data' })
    expect([...children.keys()].sort()).toEqual(
      [...trade2DataDatasets, 'stat_bridge'].sort(),
    )
    const expected = expectedRows()
    const counts = fixtureEntryCounts()
    const state = await refState(env.db)
    for (const dataset of trade2DataDatasets) {
      const { rows, skipped } = expected[dataset]
      expect(children.get(dataset), dataset).toMatchObject({
        status: 'succeeded',
        fetched: rows.length + skipped,
        upserted: rows.length,
        deleted: 0,
        skipped,
      })
      expect(state[dataset], dataset).toHaveLength(counts[dataset])
      expect(sortedByKey(state[dataset].map(writtenFields)), dataset).toEqual(
        sortedByKey<object>(rows),
      )
    }
  })

  test('J2: the run and every child carry the given game version as label', async () => {
    const env = await setup([
      ['0.5.5', '2026-09-02T00:00:00Z'],
      ['0.5.6', '2026-11-01T00:00:00Z'],
    ])
    await runJob(env, base, { data: { gameVersion: '0.5.5' } })
    const { run, children } = await lastRun(env.db)
    expect(run.sourceVersion).toBe('0.5.5')
    for (const child of children.values()) {
      expect(child.sourceVersion).toBe('0.5.5')
    }
    const labels = await env.db
      .select({ label: rawObjects.label })
      .from(rawObjects)
    expect(new Set(labels.map(row => row.label))).toEqual(new Set(['0.5.5']))
  })

  test('J3: without an argument the label is the newest row, 0.5.6 over 0.5.5', async () => {
    const env = await setup([
      ['0.5.5', '2026-09-02T00:00:00Z'],
      ['0.5.6', '2026-11-01T00:00:00Z'],
    ])
    await runJob(env)
    expect((await lastRun(env.db)).run.sourceVersion).toBe('0.5.6')
  })

  test('J4: with no game_versions row the job fails final before any request and writes nothing', async () => {
    const env = await setup([])
    const outcome = await runJob(env)
    expect(outcome).toMatchObject({
      ok: true,
      results: [
        {
          status: 'deadletter',
          output: {
            message: expect.stringContaining('no game version') as string,
          },
        },
      ],
    })
    expect(outcome.fetched).toEqual([])
    const { run, children } = await lastRun(env.db)
    expect(run.status).toBe('failed')
    expect(children.size).toBe(0)
    expect(await env.db.select().from(rawObjects)).toEqual([])
    const state = await refState(env.db)
    for (const dataset of trade2DataDatasets) expect(state[dataset]).toEqual([])
  })

  test('J5: an unknown game version fails the same way', async () => {
    const env = await setup()
    const outcome = await runJob(env, base, { data: { gameVersion: '9.9.9' } })
    expect(outcome).toMatchObject({
      ok: true,
      results: [
        {
          status: 'deadletter',
          output: {
            message: expect.stringContaining(
              'unknown game version "9.9.9"',
            ) as string,
          },
        },
      ],
    })
    expect(outcome.fetched).toEqual([])
    const { run, children } = await lastRun(env.db)
    expect(run.status).toBe('failed')
    expect(children.size).toBe(0)
    expect(await env.db.select().from(rawObjects)).toEqual([])
    const state = await refState(env.db)
    for (const dataset of trade2DataDatasets) expect(state[dataset]).toEqual([])
  })

  test('J6: a second run with the same bodies ends every child with no change and moves no ref row', async () => {
    const env = await setup()
    await runJob(env)
    const before = await refState(env.db)
    expect(await runJob(env)).toMatchObject({ ok: true })
    const { run, children } = await lastRun(env.db)
    expect(run.status).toBe('succeeded')
    for (const dataset of trade2DataDatasets) {
      const child = children.get(dataset)
      expect(child, dataset).toMatchObject({
        status: 'succeeded',
        sourceVersion: '0.5.5',
        upserted: 0,
        deleted: 0,
      })
      expect(child?.rawHash).toMatch(/^[0-9a-f]{64}$/)
      expect(await messagesOf(env.db, child?.id), dataset).toContain(
        'no change',
      )
    }
    expect(await refState(env.db)).toEqual(before)
  })

  test('J7: the same bytes under another game version are no change and carry the new label', async () => {
    const env = await setup([
      ['0.5.5', '2026-09-02T00:00:00Z'],
      ['0.5.6', '2026-11-01T00:00:00Z'],
    ])
    await runJob(env, base, { data: { gameVersion: '0.5.5' } })
    await runJob(env)
    const { run, children } = await lastRun(env.db)
    expect(run.sourceVersion).toBe('0.5.6')
    const stored = await env.db
      .select({
        dataset: rawObjects.dataset,
        label: rawObjects.label,
        hash: rawObjects.hash,
      })
      .from(rawObjects)
    for (const dataset of trade2DataDatasets) {
      const child = children.get(dataset)
      expect(child?.sourceVersion, dataset).toBe('0.5.6')
      expect(await messagesOf(env.db, child?.id), dataset).toContain(
        'no change',
      )
      const own = stored.filter(row => row.dataset === dataset)
      expect(own.map(row => row.label).sort(), dataset).toEqual([
        '0.5.5',
        '0.5.6',
      ])
      expect(new Set(own.map(row => row.hash)).size, dataset).toBe(1)
    }
  })

  test('J8: a changed, a removed and a new stat give 2 upserted and 1 deleted, and nothing else moves', async () => {
    const env = await setup()
    await runJob(env)
    const before = await refState(env.db)
    await runJob(
      env,
      bodiesWith({
        stats: {
          body: editGroups(groups => {
            const { entries } = groupNamed(groups, 'explicit')
            const [changed, removed] = entries
            if (changed === undefined || removed === undefined) {
              throw new Error('the explicit group has fewer than 2 entries')
            }
            changed['type'] = 'changed'
            entries.splice(1, 1)
            entries.push({ id: 'explicit.new', text: 'new', type: 'explicit' })
          }),
        },
      }),
    )
    const { children } = await lastRun(env.db)
    expect(children.get('stats')).toMatchObject({ upserted: 2, deleted: 1 })
    for (const dataset of ['items', 'static', 'filters'] as const) {
      expect(await messagesOf(env.db, children.get(dataset)?.id)).toContain(
        'no change',
      )
    }
    const after = await refState(env.db)
    const unchanged = after.stats.filter(row =>
      before.stats.some(old => JSON.stringify(old) === JSON.stringify(row)),
    )
    expect(unchanged).toHaveLength(before.stats.length - 2)
    expect(after.items).toEqual(before.items)
  })

  test('J9: a schema drift in items fails that child with SourceSchemaError, leaves ref_trade_items as it was, the others import and the job is not retried', async () => {
    const env = await setup()
    await runJob(env)
    const before = await refState(env.db)
    const outcome = await runJob(env, driftedItems())
    expect(outcome).toMatchObject({
      ok: true,
      results: [{ status: 'deadletter' }],
    })
    const { children } = await lastRun(env.db)
    expect(children.get('items')).toMatchObject({ status: 'failed' })
    expect(errorOf(children.get('items'))?.name).toBe('SourceSchemaError')
    for (const dataset of ['stats', 'static', 'filters'] as const) {
      expect(children.get(dataset)?.status, dataset).toBe('succeeded')
    }
    expect(await refState(env.db)).toEqual(before)
    const stored = await env.db
      .select({ hash: rawObjects.hash })
      .from(rawObjects)
      .where(eq(rawObjects.dataset, 'items'))
    expect(stored.map(row => row.hash)).toContain(
      children.get('items')?.rawHash,
    )
  })

  test('J10: static answering 403 is a plain error, so pg-boss retries, and the table stays as it was', async () => {
    const env = await setup()
    await runJob(env)
    const before = await refState(env.db)
    const outcome = await runJob(env, bodiesWith({ static: { status: 403 } }))
    expect(outcome.ok).toBe(false)
    const { children } = await lastRun(env.db)
    expect(children.get('static')?.status).toBe('failed')
    expect(errorOf(children.get('static'))?.name).toBe('HttpAuthError')
    expect(children.get('filters')?.status).toBe('succeeded')
    expect(await refState(env.db)).toEqual(before)
  })

  test('J11: a stat repeated with the same id and text fails stats with duplicate keys and leaves the table as it was', async () => {
    const env = await setup()
    await runJob(env)
    const before = await refState(env.db)
    const outcome = await runJob(
      env,
      bodiesWith({
        stats: {
          body: editGroups(groups => {
            const [first] = groupNamed(groups, 'explicit').entries
            if (first === undefined) throw new Error('no explicit stat')
            groupNamed(groups, 'implicit').entries.push({ ...first })
          }),
        },
      }),
    )
    expect(outcome).toMatchObject({
      ok: true,
      results: [{ status: 'deadletter' }],
    })
    const { children } = await lastRun(env.db)
    expect(errorOf(children.get('stats'))).toMatchObject({
      name: 'ReferenceDataError',
      message: expect.stringContaining(
        'duplicate keys in ref_trade_stats input',
      ) as string,
    })
    expect(children.get('items')?.status).toBe('succeeded')
    expect(await refState(env.db)).toEqual(before)
  })

  test('J12: stats with every group emptied fails with SourceSchemaError "no entries", not the empty-import refusal', async () => {
    const env = await setup()
    await runJob(env)
    const before = await refState(env.db)
    const outcome = await runJob(
      env,
      bodiesWith({
        stats: {
          body: editGroups(groups => {
            for (const group of groups) group.entries = []
          }),
        },
      }),
    )
    expect(outcome).toMatchObject({
      ok: true,
      results: [{ status: 'deadletter' }],
    })
    const { children } = await lastRun(env.db)
    expect(errorOf(children.get('stats'))).toMatchObject({
      name: 'SourceSchemaError',
      message: expect.stringContaining('no entries') as string,
    })
    expect(await refState(env.db)).toEqual(before)
  })

  test('J13: a filters body cut in half fails that dataset only', async () => {
    const env = await setup()
    await runJob(env)
    const before = await refState(env.db)
    const outcome = await runJob(
      env,
      bodiesWith({ filters: { body: text => text.slice(0, text.length / 2) } }),
    )
    expect(outcome).toMatchObject({
      ok: true,
      results: [{ status: 'deadletter' }],
    })
    const { children } = await lastRun(env.db)
    expect(children.get('filters')?.status).toBe('failed')
    expect(children.get('stats')?.status).toBe('succeeded')
    expect(await refState(env.db)).toEqual(before)
  })

  test('J14: a job that expires when items is fetched starts no further dataset', async () => {
    const env = await setup()
    await runJob(env, base, { expireAt: 'items' })
    const { run, children } = await lastRun(env.db)
    expect(run.status).toBe('expired')
    expect(children.get('stats')?.status).toBe('succeeded')
    expect(children.has('static')).toBe(false)
    expect(children.has('filters')).toBe(false)
  })

  test('J15: a run leaves the response cache empty', async () => {
    const env = await setup()
    expect((await runJob(env)).cacheSize).toBe(0)
  })

  test('J16: after a run the four helpers return every row the rows function made, each with its group', async () => {
    const env = await setup()
    await runJob(env)
    const expected = expectedRows()
    const stats = await tradeStats(env.db)
    const items = await tradeItems(env.db)
    const staticRows = await tradeStatic(env.db)
    const filters = await tradeFilters(env.db)
    expect(sortedByKey(stats)).toEqual(
      sortedByKey(expected.stats.rows.map(asHelperRow)),
    )
    expect(sortedByKey(items)).toEqual(
      sortedByKey(expected.items.rows.map(asHelperRow)),
    )
    expect(sortedByKey(staticRows)).toEqual(
      sortedByKey(expected.static.rows.map(asHelperRow)),
    )
    expect(sortedByKey(filters)).toEqual(
      sortedByKey(expected.filters.rows.map(asHelperRow)),
    )
    const rune = (rows: { data: { group: { id: string } } }[]) =>
      rows.filter(row => row.data.group.id === 'rune').length
    expect(stats.filter(row => row.group.id === 'rune')).toHaveLength(
      rune(expected.stats.rows),
    )
    expect(rune(expected.stats.rows)).toBeGreaterThan(0)
  })

  test('J17: the static child skips exactly the separator rows of the fixture', async () => {
    const env = await setup()
    await runJob(env)
    const separators = fixture.static.result
      .flatMap(group => group.entries)
      .filter(entry => entry.id === 'sep').length
    expect(separators).toBeGreaterThanOrEqual(1)
    expect((await lastRun(env.db)).children.get('static')?.skipped).toBe(
      separators,
    )
  })

  test('J18: a hosted process imports too, because trade2-data is not local only', async () => {
    const env = await setup()
    expect(await runJob(env, base, { hosted: true })).toMatchObject({
      ok: true,
    })
    expect((await lastRun(env.db)).run.status).toBe('succeeded')
  })

  test('J19a: the same failed bytes are parsed again on the next run, never no change', async () => {
    const env = await setup()
    const drifted = driftedItems()
    await runJob(env, drifted)
    const first = (await lastRun(env.db)).children.get('items')
    await runJob(env, drifted)
    const second = (await lastRun(env.db)).children.get('items')
    expect(second).toMatchObject({
      status: 'failed',
      rawHash: first?.rawHash,
    })
    expect(await messagesOf(env.db, second?.id)).not.toContain('no change')
  })

  test('J19b: after a success, failed bytes are parsed on every run and the successful bytes coming back are no change', async () => {
    const env = await setup()
    await runJob(env)
    const imported = await refState(env.db)
    const success = (await lastRun(env.db)).children.get('items')
    const drifted = driftedItems()
    for (const attempt of [1, 2]) {
      await runJob(env, drifted)
      const items = (await lastRun(env.db)).children.get('items')
      expect(items?.status, `attempt ${String(attempt)}`).toBe('failed')
      expect(items?.rawHash).not.toBe(success?.rawHash)
      expect(await messagesOf(env.db, items?.id)).not.toContain('no change')
    }
    await runJob(env)
    const back = (await lastRun(env.db)).children.get('items')
    expect(back).toMatchObject({
      status: 'succeeded',
      rawHash: success?.rawHash,
      upserted: 0,
    })
    expect(await messagesOf(env.db, back?.id)).toContain('no change')
    expect(await refState(env.db)).toEqual(imported)
  })
  test('J20: a trade2 import ends with a stat_bridge child that rebuilds the bridge and reports per group; a second run with the same bodies writes nothing', async () => {
    const env = await setup()
    await loadRepoe(env.db)
    expect(await runJob(env)).toMatchObject({ ok: true })
    const first = await lastRun(env.db)
    const bridge = first.children.get('stat_bridge')
    const rows = await env.db.select().from(statBridge)
    expect(rows.length).toBeGreaterThan(0)
    expect(bridge).toMatchObject({
      status: 'succeeded',
      sourceVersion: '0.5.5',
      fetched: rows.length,
      upserted: rows.length,
      deleted: 0,
      rawHash: null,
    })
    const [event] = await bridgeEvents(env.db, bridge?.id)
    expect(event).toMatchObject({ level: 'info', step: 'stat-bridge' })
    expect(event?.message).toMatch(
      /^stat_bridge: \d+ links, \d+ trade ids and \d+ RePoE stats unmatched; \d+ inserted, 0 deleted; matched per trade2 group: (\w+ \d+\.\d%(, )?)+$/,
    )
    const report = (
      event?.data as {
        report: {
          trade: Record<string, { ids: number; matched: number; rate: number }>
        }
      }
    ).report
    expect(report.trade['explicit']?.matched).toBeGreaterThan(0)
    expect(event?.message).toContain(
      `explicit ${((report.trade['explicit']?.rate ?? 0) * 100).toFixed(1)}%`,
    )
    const tradeIds = new Set(
      (await env.db.select().from(statBridge))
        .filter(row => row.tradeGroup === 'explicit')
        .map(row => row.tradeStatId),
    )
    expect(report.trade['explicit']?.ids).toBe(tradeIds.size)

    expect(await runJob(env)).toMatchObject({ ok: true })
    const second = (await lastRun(env.db)).children.get('stat_bridge')
    expect(second).toMatchObject({
      status: 'succeeded',
      fetched: rows.length,
      upserted: 0,
      deleted: 0,
    })
  })

  test('J21: with no RePoE stat translations the stat_bridge child warns, writes nothing and the run succeeds', async () => {
    const env = await setup()
    expect(await runJob(env)).toMatchObject({ ok: true })
    const { run, children } = await lastRun(env.db)
    expect(run.status).toBe('succeeded')
    const bridge = children.get('stat_bridge')
    expect(bridge).toMatchObject({ status: 'succeeded', upserted: 0 })
    expect(await bridgeEvents(env.db, bridge?.id)).toMatchObject([
      {
        level: 'warn',
        message: 'stat bridge not rebuilt: no-stat-translations',
      },
    ])
    expect(await env.db.select().from(statBridge)).toEqual([])
  })

  test('J22: a dataset that fails still rebuilds the bridge, and the job still fails', async () => {
    const env = await setup()
    await loadRepoe(env.db)
    const outcome = await runJob(env, driftedItems())
    expect(outcome).toMatchObject({
      ok: true,
      results: [{ status: 'deadletter' }],
    })
    const { run, children } = await lastRun(env.db)
    expect(run.status).toBe('failed')
    expect(children.get('items')?.status).toBe('failed')
    expect(children.get('stat_bridge')).toMatchObject({ status: 'succeeded' })
    expect((await env.db.select().from(statBridge)).length).toBeGreaterThan(0)
  })
})
