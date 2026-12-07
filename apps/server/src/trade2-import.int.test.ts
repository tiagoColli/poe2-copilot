import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Clock } from '@poe2/core'
import {
  createDb,
  gameVersions,
  ingestRuns,
  migrateDatabase,
  type DbHandle,
} from '@poe2/db'
import { createScratchDatabase, type ScratchDatabase } from '@poe2/db/testing'
import { createSources, trade2Data } from '@poe2/sources'
import { replayClient, trade2DataFixtureFiles } from '@poe2/sources/testing'
import { isNull } from 'drizzle-orm'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { createRuntime } from './runtime.ts'
import { runTrade2Import } from './trade2-import.ts'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 })

const SECRET_URL = 'postgres://u:secret-pw-91@127.0.0.1:1/x_test'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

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

const VERSIONS = [
  { version: '0.5.5', releasedAt: new Date('2026-09-02') },
  { version: '0.5.6', releasedAt: new Date('2026-11-01') },
]

async function setup({
  withVersions,
  close = () => Promise.resolve(),
}: {
  withVersions: boolean
  close?: () => Promise<void>
}) {
  const scratch: ScratchDatabase = await createScratchDatabase()
  cleanups.push(scratch.drop)
  await migrateDatabase(scratch.url)
  const handle: DbHandle = createDb(scratch.url)
  cleanups.push(handle.close)
  const root = await mkdtemp(join(tmpdir(), 'poe2-trade2-import-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  if (withVersions) await handle.db.insert(gameVersions).values(VERSIONS)
  const client = await replayClient(trade2DataFixtureFiles(), {
    adapters: [trade2Data],
    clock: skippingClock(),
  })
  cleanups.push(() => client.close())
  const runtimeClose = vi.fn(close)
  const runtime = {
    http: client.http,
    sources: createSources(client.http),
    db: handle.db,
    cacheStore: 'memory',
    close: runtimeClose,
  } as unknown as ReturnType<typeof createRuntime>
  return { db: handle.db, root, runtime, close: runtimeClose }
}

async function parentRuns(db: Awaited<ReturnType<typeof setup>>['db']) {
  return db.select().from(ingestRuns).where(isNull(ingestRuns.parentRunId))
}

async function importWith(
  fixture: Awaited<ReturnType<typeof setup>>,
  argv: string[],
) {
  const out: string[] = []
  const err: string[] = []
  const code = await runTrade2Import({
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      HTTP_CONTACT: 'dev@example.com',
      DATABASE_URL: SECRET_URL,
      RAW_STORE_PATH: join(fixture.root, 'raw'),
      USER: 'tiago',
    },
    argv,
    root: fixture.root,
    stdout: text => out.push(text),
    stderr: text => err.push(text),
    createRuntime: () => fixture.runtime,
  })
  return { code, out: out.join('\n'), err: err.join('\n') }
}

describe('pnpm trade2:import', () => {
  test('C1: --game-version runs the job once under that version, not the newest, prints its result and exits 0, logged as a cli run', async () => {
    const fixture = await setup({ withVersions: true })
    const { code, out } = await importWith(fixture, ['--game-version', '0.5.5'])
    expect(code).toBe(0)
    expect(JSON.parse(out)).toEqual({
      gameVersion: '0.5.5',
      datasets: {
        stats: 'imported',
        items: 'imported',
        static: 'imported',
        filters: 'imported',
      },
    })
    const runs = await parentRuns(fixture.db)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({
      trigger: 'cli',
      startedBy: 'tiago',
      job: 'trade2-reference',
      sourceVersion: '0.5.5',
    })
    expect(fixture.close).toHaveBeenCalledOnce()
  })

  test('C4: without --game-version it runs under the newest game version', async () => {
    const fixture = await setup({ withVersions: true })
    const { code, out } = await importWith(fixture, [])
    expect(code).toBe(0)
    expect(JSON.parse(out)).toMatchObject({ gameVersion: '0.5.6' })
    const runs = await parentRuns(fixture.db)
    expect(runs.map(run => run.sourceVersion)).toEqual(['0.5.6'])
  })

  test('C5: a close that fails after a good run keeps exit 0 and reports it scrubbed', async () => {
    const fixture = await setup({
      withVersions: true,
      close: () => Promise.reject(new Error(`end failed for ${SECRET_URL}`)),
    })
    const { code, out, err } = await importWith(fixture, [])
    expect(code).toBe(0)
    expect(JSON.parse(out)).toMatchObject({ gameVersion: '0.5.6' })
    expect(err).toContain('closing failed: end failed')
    expect(err).not.toContain('secret-pw-91')
  })

  test('C2: with no game version row it exits 1, says so, and never prints the password', async () => {
    const fixture = await setup({ withVersions: false })
    const { code, err } = await importWith(fixture, [])
    expect(code).toBe(1)
    expect(err).toContain('no game version')
    expect(err).not.toContain('secret-pw-91')
    expect(fixture.close).toHaveBeenCalledOnce()
  })

  test('C3: a runtime that fails with the database url in its message is scrubbed', async () => {
    const out: string[] = []
    const err: string[] = []
    const code = await runTrade2Import({
      env: {
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        HTTP_CONTACT: 'dev@example.com',
        DATABASE_URL: SECRET_URL,
      },
      argv: [],
      root: tmpdir(),
      stdout: text => out.push(text),
      stderr: text => err.push(text),
      createRuntime: () => {
        throw new Error(`connect failed for ${SECRET_URL}`)
      },
    })
    expect(code).toBe(1)
    expect(err.join('\n')).toContain('connect failed')
    expect(err.join('\n')).not.toContain('secret-pw-91')
  })
})
