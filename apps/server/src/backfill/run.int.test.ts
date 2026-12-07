import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createFileBlobBackend,
  loadDatabaseConfig,
  loadEnvFile,
  sha256Hex,
  type Clock,
} from '@poe2/core'
import { createRawStore, rawObjects, type Db } from '@poe2/db'
import { createTestDb, withRollback } from '@poe2/db/testing'
import { rawRegistry } from '@poe2/sources'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'vitest'
import { runBackfill, type BackfillFetch } from './run.ts'

loadEnvFile(process.env)
const handle = createTestDb(loadDatabaseConfig(process.env))

afterAll(async () => {
  await handle.close()
})

const RoA = 'Runes of Aldur'
const NOON = Date.UTC(2026, 11, 6, 12)
const CORE = { items: [{ id: 'divine' }], rates: { divine: 0.1 } }
const DETAILS = '{"pairs":[{"id":"exalted","history":[]}]}'

function body(endpoint: string, params: Record<string, unknown>): string {
  switch (endpoint) {
    case 'leagues':
      return JSON.stringify([{ id: RoA, name: RoA }])
    case 'exchange-overview':
      return JSON.stringify(
        params.type === 'Currency'
          ? {
              core: CORE,
              lines: [{ id: 'a' }, { id: 'b' }],
              items: [{ detailsId: 'a' }, { detailsId: 'b' }],
            }
          : { core: CORE, lines: [], items: [], type: params.type },
      )
    case 'unique-overview':
      return JSON.stringify({
        core: { rates: {} },
        lines: [],
        type: params.type,
      })
    case 'exchange-details':
      return DETAILS
    default:
      throw new Error(`unexpected ${endpoint}`)
  }
}

const served: { dataset: string; bytes: Buffer }[] = []

const fetch: BackfillFetch = (_source, endpoint, params) => {
  const bytes = Buffer.from(body(endpoint, params))
  served.push({ dataset: endpoint, bytes })
  return Promise.resolve({
    statusCode: 200,
    body: bytes,
    contentType: 'application/json; charset=utf-8',
    fetchedAt: new Date(NOON),
    url: '',
  })
}

const clock: Clock = {
  now: () => NOON,
  sleep: () => Promise.resolve(),
}

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'poe2-backfill-'))
  served.length = 0
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function run(db: Db) {
  const store = createRawStore({
    db,
    backend: createFileBlobBackend(root),
    registry: rawRegistry,
    clock: { now: () => NOON },
  })
  return runBackfill({
    fetch,
    store,
    clock,
    leagues: { ninja: [RoA], scout: [] },
    log: { info: () => undefined },
    env: {},
  }).then(summary => ({ summary, store }))
}

const rowsOf = (db: Db) =>
  db
    .select()
    .from(rawObjects)
    .where(eq(rawObjects.source, 'poe-ninja'))
    .orderBy(rawObjects.id)

describe('runBackfill with the real raw store', () => {
  test('stores each 200 body byte for byte under its sha256 in the file backend', () =>
    withRollback(handle.db, async tx => {
      const { summary, store } = await run(tx)
      expect(summary.exitCode).toBe(0)
      expect(served.length).toBeGreaterThan(0)
      for (const { bytes } of served) {
        const hash = sha256Hex(bytes)
        expect(await store.get(hash)).toEqual(bytes)
        expect(
          await readFile(join(root, 'sha256', hash.slice(0, 2), hash)),
        ).toEqual(bytes)
      }
    }))

  test('writes one raw_objects row per response with source, dataset and stored_at', () =>
    withRollback(handle.db, async tx => {
      await run(tx)
      const rows = await rowsOf(tx)
      expect(rows).toHaveLength(served.length)
      expect(rows.map(row => row.dataset)).toEqual([
        'leagues',
        `exchange-overview:${RoA}:Currency`,
        `exchange-details:${RoA}:Currency:a`,
        `exchange-details:${RoA}:Currency:b`,
        ...[
          'Fragments',
          'Abyss',
          'UncutGems',
          'LineageSupportGems',
          'Essences',
          'SoulCores',
          'Idols',
          'Runes',
          'Ritual',
          'Expedition',
          'Delirium',
          'Breach',
          'Verisium',
        ].map(type => `exchange-overview:${RoA}:${type}`),
        ...[
          'UniqueWeapons',
          'UniqueArmours',
          'UniqueAccessories',
          'UniqueFlasks',
          'UniqueCharms',
          'UniqueJewels',
          'UniqueSanctumRelics',
          'UniqueTablets',
          'PrecursorTablets',
        ].map(type => `unique-overview:${RoA}:${type}`),
      ])
      for (const row of rows) {
        expect(row).toMatchObject({
          source: 'poe-ninja',
          label: null,
          contentType: 'application/json; charset=utf-8',
          storedAt: new Date(NOON),
        })
      }
      const details = rows.find(row => row.dataset.endsWith('Currency:a'))
      expect(details?.size).toBe(Buffer.byteLength(DETAILS))
    }))

  test('the same bytes served for two datasets are one file and two rows', () =>
    withRollback(handle.db, async tx => {
      await run(tx)
      const hash = sha256Hex(Buffer.from(DETAILS))
      const rows = (await rowsOf(tx)).filter(row => row.hash === hash)
      expect(rows.map(row => row.dataset)).toEqual([
        `exchange-details:${RoA}:Currency:a`,
        `exchange-details:${RoA}:Currency:b`,
      ])
      expect(await readdir(join(root, 'sha256', hash.slice(0, 2)))).toEqual([
        hash,
      ])
    }))

  test('a second run over the real store requests nothing', () =>
    withRollback(handle.db, async tx => {
      const before = await run(tx)
      const first = served.length
      const rows = (await rowsOf(tx)).length
      const { summary } = await run(tx)
      expect(served).toHaveLength(first)
      expect(summary.rows.every(row => row.stored === 0)).toBe(true)
      const total = (key: 'stored' | 'already', list: typeof summary.rows) =>
        list.reduce((sum, row) => sum + row[key], 0)
      expect(total('stored', before.summary.rows)).toBeGreaterThan(0)
      expect(total('already', summary.rows)).toBe(
        total('stored', before.summary.rows),
      )
      expect(await rowsOf(tx)).toHaveLength(rows)
    }))
})
