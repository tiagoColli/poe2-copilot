import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  loadDatabaseConfig,
  loadEnvFile,
  type CachedResponse,
  type Clock,
} from '@poe2/core'
import { createMemoryBlobBackend } from '@poe2/core/raw-blob-testing'
import {
  createRawStore,
  ingestRuns,
  leagues,
  rawObjects,
  type Db,
} from '@poe2/db'
import { createTestDb, withLeaguesRollback } from '@poe2/db/testing'
import {
  createSources,
  poeNinja,
  rawRegistry,
  SourceSchemaError,
  trade2,
  type SourceHttp,
  type SourceName,
} from '@poe2/sources'
import { replayClient } from '@poe2/sources/testing'
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest'
import { testJobContext } from '../test-context.ts'
import { runLeagueSync } from './job.ts'

vi.setConfig({ testTimeout: 30_000 })

loadEnvFile(process.env)
const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

afterAll(async () => {
  await handle.close()
})

const NOW = new Date('2026-12-07T21:05:00Z')
const LATER = new Date('2026-12-07T21:06:00Z')
const TRADE2_AGE_S = 1144
const TRADE2_AT = new Date(NOW.getTime() - TRADE2_AGE_S * 1000)
const NINJA_FILE = join(
  import.meta.dirname,
  'fixtures',
  'poe-ninja-leagues.json',
)
const TRADE2_FILE = join(import.meta.dirname, 'fixtures', 'trade2-leagues.json')
const FIXTURE_NAMES = [
  'Forbidden Rites',
  'HC Forbidden Rites',
  'HC Runes of Aldur',
  'Hardcore',
  'Runes of Aldur',
  'Standard',
]

const clock: Clock = {
  now: () => NOW.getTime(),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
}

let open: { close(): Promise<void> }[] = []

afterEach(async () => {
  for (const client of open) await client.close()
  open = []
})

type Override = (url: string) => Promise<CachedResponse> | undefined

type SourcesOptions = {
  hosted?: boolean
  ninja?: Override
  trade2?: Override
}

async function sourcesFor({ hosted = false, ...overrides }: SourcesOptions) {
  const ninja = await replayClient(NINJA_FILE, { adapters: [poeNinja], clock })
  const listed = await replayClient(TRADE2_FILE, { adapters: [trade2], clock })
  open.push(ninja, listed)
  const calls: string[] = []
  const http: SourceHttp<SourceName> = {
    getCached(source, url, init) {
      calls.push(source)
      if (source === 'trade2') {
        return (
          overrides.trade2?.(url) ?? listed.http.getCached('trade2', url, init)
        )
      }
      if (source === 'poe-ninja') {
        return (
          overrides.ninja?.(url) ?? ninja.http.getCached('poe-ninja', url, init)
        )
      }
      return Promise.reject(new Error(`no replay for ${source}`))
    },
    request: () => Promise.reject(new Error('no POST in this test')),
  }
  return { sources: createSources(http, { hosted }), calls }
}

function response(statusCode: number, body: string): CachedResponse {
  return {
    statusCode,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(body),
    fetchedAt: NOW,
    cache: 'miss',
  }
}

async function addSucceededRun(tx: Db, job = 'leagues'): Promise<void> {
  await addRun(tx, job, 'succeeded')
}

async function addRun(
  tx: Db,
  job: string,
  status: 'succeeded' | 'failed',
): Promise<void> {
  const startedAt = new Date(NOW.getTime() - 24 * 3600 * 1000)
  await tx.insert(ingestRuns).values({
    jobId: randomUUID(),
    job,
    source: 'poe-ninja',
    dataset: 'leagues',
    trigger: 'cron',
    status,
    attempt: 1,
    startedAt,
    finishedAt: startedAt,
    expiresAt: new Date(startedAt.getTime() + 900_000),
  })
}

async function storeLeague(
  tx: Db,
  values: Partial<typeof leagues.$inferInsert> & { name: string },
): Promise<void> {
  await tx.insert(leagues).values({ realm: 'poe2', active: true, ...values })
}

async function run(
  tx: Db,
  options: SourcesOptions & {
    signal?: AbortSignal
    failTrade2Store?: boolean
  } = {},
) {
  const { sources, calls } = await sourcesFor(options)
  const store = createRawStore({
    db: tx,
    backend: createMemoryBlobBackend(),
    registry: rawRegistry,
  })
  const rawStore: typeof store = options.failTrade2Store
    ? {
        ...store,
        put: (source, ...rest) =>
          source === 'trade2'
            ? Promise.reject(new Error('trade2 file refused'))
            : store.put(source, ...rest),
      }
    : store
  const ctx = testJobContext({
    db: tx,
    sources,
    rawStore,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  let error: unknown
  let value: unknown
  try {
    value = await runLeagueSync(ctx)
  } catch (thrown) {
    error = thrown
  }
  const stored = await ctx.closeRun()
  return { error, value, calls, stored }
}

async function rows(tx: Db) {
  const all = await tx.select().from(leagues)
  return all.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

describe('leagues job', () => {
  test('the first run estimates no start', async () => {
    await withLeaguesRollback(db, async tx => {
      const { error, stored } = await run(tx)
      expect(error).toBeUndefined()
      const stored6 = await rows(tx)
      expect(stored6.map(row => row.name)).toEqual(FIXTURE_NAMES)
      for (const row of stored6) expect(row.startsAt).toBeNull()
      expect(stored.events).toContainEqual(
        expect.objectContaining({ level: 'info', step: 'first-run' }),
      )
      expect(stored.events).toContainEqual(
        expect.objectContaining({
          level: 'info',
          step: 'insert',
          data: { name: 'Standard', startsAt: null, estimated: false },
        }),
      )
    })
  })

  test('a local run reads both lists and stores the union', async () => {
    await withLeaguesRollback(db, async tx => {
      await addSucceededRun(tx)
      for (const name of FIXTURE_NAMES.filter(n => n !== 'Runes of Aldur')) {
        await storeLeague(tx, { name })
      }
      const { error, calls, stored } = await run(tx)
      expect(error).toBeUndefined()
      expect(calls).toEqual(['poe-ninja', 'trade2'])
      const added = (await rows(tx)).find(row => row.name === 'Runes of Aldur')
      expect(added).toMatchObject({
        startsAt: TRADE2_AT,
        startsAtEstimated: true,
        active: true,
      })
      expect(stored.events).toContainEqual(
        expect.objectContaining({
          level: 'info',
          step: 'insert',
          data: {
            name: 'Runes of Aldur',
            startsAt: TRADE2_AT.toISOString(),
            estimated: true,
          },
        }),
      )
      expect(stored.events.filter(event => event.step === 'first-run')).toEqual(
        [],
      )
      expect(
        stored.events.filter(event => event.step === 'insert'),
      ).toHaveLength(1)
      expect(stored.run).toMatchObject({ fetched: 12, upserted: 6 })
      const kept = (await rows(tx)).filter(row => row.name !== 'Runes of Aldur')
      expect(kept.map(row => row.startsAt)).toEqual([
        null,
        null,
        null,
        null,
        null,
      ])
    })
  })

  test('a hosted run skips trade2 with an info event and syncs from poe.ninja', async () => {
    await withLeaguesRollback(db, async tx => {
      const { error, calls, stored } = await run(tx, { hosted: true })
      expect(error).toBeUndefined()
      expect(calls).toEqual(['poe-ninja'])
      expect(stored.events).toContainEqual(
        expect.objectContaining({
          level: 'info',
          step: 'trade2',
          message: 'trade2 skipped: hosted process',
        }),
      )
      expect((await rows(tx)).map(row => row.name)).toEqual(FIXTURE_NAMES)
      const trade2Raw = (await tx.select().from(rawObjects)).filter(
        row => row.source === 'trade2',
      )
      expect(trade2Raw).toEqual([])
    })
  })

  test('trade2 failing is a warning and the run syncs from poe.ninja', async () => {
    await withLeaguesRollback(db, async tx => {
      const { error, stored } = await run(tx, {
        trade2: () => Promise.resolve(response(503, 'down')),
      })
      expect(error).toBeUndefined()
      const warning = stored.events.find(event => event.step === 'trade2')
      expect(warning).toMatchObject({ level: 'warn' })
      expect(JSON.stringify(warning?.data)).toContain('503')
      expect(await rows(tx)).toHaveLength(6)
      expect(stored.run.status).toBe('succeeded')
    })
  })

  test('poe.ninja failing writes nothing', async () => {
    await withLeaguesRollback(db, async tx => {
      await storeLeague(tx, { name: 'Old' })
      const { error, calls } = await run(tx, {
        ninja: () => Promise.resolve(response(200, '[]')),
      })
      expect(error).toBeInstanceOf(SourceSchemaError)
      expect(calls).toEqual(['poe-ninja'])
      const stored = await rows(tx)
      expect(stored.map(row => [row.name, row.active])).toEqual([['Old', true]])
    })
  })

  test('a run writes counts, the poe.ninja raw hash and both raw files', async () => {
    await withLeaguesRollback(db, async tx => {
      const { stored } = await run(tx)
      const raw = (await tx.select().from(rawObjects)).filter(
        row => row.dataset === 'leagues',
      )
      const ninjaHash = raw.find(row => row.source === 'poe-ninja')?.hash
      expect(raw.map(row => row.source).sort()).toEqual(['poe-ninja', 'trade2'])
      expect(ninjaHash).toBeDefined()
      expect(stored.run.rawHash).toBe(ninjaHash)
      expect(stored.run).toMatchObject({ fetched: 12, upserted: 6 })
    })
  })

  test('a run leaves a hand-set start alone', async () => {
    await withLeaguesRollback(db, async tx => {
      await addSucceededRun(tx)
      const start = new Date('2026-09-04T20:00:00Z')
      await storeLeague(tx, {
        name: 'Forbidden Rites',
        startsAt: start,
        startsAtEstimated: false,
      })
      const { error } = await run(tx)
      expect(error).toBeUndefined()
      const row = (await rows(tx)).find(r => r.name === 'Forbidden Rites')
      expect(row).toMatchObject({
        startsAt: start,
        startsAtEstimated: false,
        lastSeenAt: TRADE2_AT,
      })
    })
  })

  test.each([
    ['only a failed earlier run of leagues', 'leagues', 'failed'],
    ['a succeeded run of another job only', 'patch-notes', 'succeeded'],
  ] as const)('%s is a first run', async (_name, job, status) => {
    await withLeaguesRollback(db, async tx => {
      await addRun(tx, job, status)
      const { stored } = await run(tx)
      for (const row of await rows(tx)) expect(row.startsAt).toBeNull()
      expect(stored.events).toContainEqual(
        expect.objectContaining({ step: 'first-run' }),
      )
    })
  })

  test('a new league with no version before its start is reported', async () => {
    await withLeaguesRollback(db, async tx => {
      await addSucceededRun(tx)
      for (const name of FIXTURE_NAMES.filter(n => n !== 'Standard')) {
        await storeLeague(tx, { name })
      }
      const { stored } = await run(tx)
      expect(stored.events).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          step: 'version',
          data: { name: 'Standard' },
        }),
      )
    })
  })

  test('an active stored league missing from poe.ninja is marked inactive', async () => {
    await withLeaguesRollback(db, async tx => {
      await storeLeague(tx, { name: 'Dawn of the Hunt' })
      await storeLeague(tx, { name: 'Long Gone', active: false })
      const { stored } = await run(tx)
      const row = (await rows(tx)).find(r => r.name === 'Dawn of the Hunt')
      expect(row?.active).toBe(false)
      expect(stored.events).toContainEqual(
        expect.objectContaining({
          level: 'info',
          step: 'deactivate',
          data: { names: ['Dawn of the Hunt'] },
        }),
      )
    })
  })

  test("a league only trade2 lists is stored inactive, and another realm's entry is ignored", async () => {
    await withLeaguesRollback(db, async tx => {
      await addSucceededRun(tx)
      await storeLeague(tx, { name: 'Only Trade2' })
      await storeLeague(tx, { name: 'Standard' })
      const body = JSON.stringify({
        result: [
          ...FIXTURE_NAMES.map(id => ({ id, realm: 'poe2', text: id })),
          { id: 'Only Trade2', realm: 'poe2', text: 'Only Trade2' },
          { id: 'Extra', realm: 'poe2', text: 'Extra' },
          { id: 'Settlers', realm: 'pc', text: 'Settlers' },
        ],
      })
      const { error, stored } = await run(tx, {
        trade2: () =>
          Promise.resolve({ ...response(200, body), fetchedAt: LATER }),
      })
      expect(error).toBeUndefined()
      const after = await rows(tx)
      expect(after.map(row => row.name)).toEqual(
        [...FIXTURE_NAMES, 'Extra', 'Only Trade2'].sort(),
      )
      expect(after.find(row => row.name === 'Extra')).toMatchObject({
        active: false,
        startsAt: LATER,
        startsAtEstimated: true,
      })
      expect(after.find(row => row.name === 'Only Trade2')?.active).toBe(false)
      expect(after.find(row => row.name === 'Standard')?.lastSeenAt).toEqual(
        NOW,
      )
      expect(stored.run).toMatchObject({ fetched: 15, upserted: 8 })
    })
  })

  test('a raw store that refuses the trade2 file fails the run and writes nothing', async () => {
    await withLeaguesRollback(db, async tx => {
      await storeLeague(tx, { name: 'Old' })
      const { error } = await run(tx, { failTrade2Store: true })
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe('trade2 file refused')
      expect((await rows(tx)).map(row => [row.name, row.active])).toEqual([
        ['Old', true],
      ])
    })
  })

  test('a stop after the fetches writes nothing', async () => {
    await withLeaguesRollback(db, async tx => {
      const controller = new AbortController()
      await storeLeague(tx, { name: 'Old' })
      const { error } = await run(tx, {
        signal: controller.signal,
        trade2: () => {
          controller.abort()
          return undefined
        },
      })
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toContain('stopped')
      expect((await rows(tx)).map(row => [row.name, row.active])).toEqual([
        ['Old', true],
      ])
    })
  })
})
