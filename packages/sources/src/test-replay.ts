import { resolve } from 'node:path'
import {
  createHttpClient,
  createLogger,
  type Clock,
  type HttpClient,
} from '@poe2/core'
import { createMemoryHttpCacheStore } from '@poe2/core/http-cache-testing'
import {
  createPlaybackAgent,
  readSnapshotEntries,
  type SnapshotFileEntry,
} from '@poe2/core/http-snapshots'
import { sourceSettings, type SourceAdapter } from './define.ts'
import { fixturesDir } from './fixtures.ts'
import { repoeDatasets } from './repoe.ts'
import { trade2DataDatasets } from './trade2-data.ts'

export { recordEntry, type RecordEntry } from './fixtures.ts'
export { runRecord } from './record.ts'

export type ReplayClient<S extends string> = {
  http: HttpClient<S>
  cacheStore: ReturnType<typeof createMemoryHttpCacheStore>
  close: () => Promise<void>
}

export type ReplaySource =
  string | readonly string[] | readonly SnapshotFileEntry[]

async function playbackOf(source: ReplaySource) {
  if (typeof source === 'string') {
    return createPlaybackAgent(resolve(fixturesDir, source))
  }
  const entries = source.every(each => typeof each === 'string')
    ? await readSnapshotEntries(source.map(file => resolve(fixturesDir, file)))
    : source
  return createPlaybackAgent(entries)
}

/**
 * The real client over recorded fixtures, with a memory cache and no
 * network. A file is relative to this package's fixtures folder, or
 * absolute; several files, or entries from `readSnapshotEntries`, replay
 * together.
 */
export async function replayClient<const A extends readonly SourceAdapter[]>(
  source: ReplaySource,
  { adapters, clock }: { adapters: A; clock?: Clock },
): Promise<ReplayClient<A[number]['name']>> {
  const agent = await playbackOf(source)
  try {
    const cacheStore = createMemoryHttpCacheStore()
    const http = createHttpClient<A[number]['name']>({
      config: { HTTP_CONTACT: 'replay@example.com', HTTP_MAX_WAIT_MS: 30000 },
      logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
      sources: sourceSettings(adapters),
      dispatcher: agent,
      cache: { store: cacheStore },
      ...(clock === undefined ? {} : { clock }),
    })
    return { http, cacheStore, close: () => agent.close() }
  } catch (error) {
    await agent.close()
    throw error
  }
}

/** The recorded RePoE files: the index page first, then one per dataset. */
export function repoeFixtureFiles(): string[] {
  return ['index', ...repoeDatasets].map(name =>
    resolve(fixturesDir, 'repoe', `${name}.json`),
  )
}

/** The recorded trade2-data files, one per dataset. */
export function trade2DataFixtureFiles(): string[] {
  return trade2DataDatasets.map(name =>
    resolve(fixturesDir, 'trade2-data', `${name}.json`),
  )
}

/** The recorded tree files: the tags, the fixture tag's commit, the trimmed export. */
export function treeFixtureFiles(): string[] {
  return ['tags', 'commit', 'data'].map(name =>
    resolve(fixturesDir, 'tree', `${name}.json`),
  )
}
