import { createLogger, createRedactor } from '@poe2/core'
import type { StoredRun } from '@poe2/db'
import {
  createMemoryRunStore,
  type MemoryRunStore,
} from '@poe2/db/run-store-testing'
import type { JobContext, JobRuntime } from './define.ts'
import { DEFAULT_JOB_SETTINGS } from './settings.ts'
import { createRunLog } from './run-log.ts'
import { refuseSend } from './send.ts'

const noModel = () =>
  Promise.reject(new Error('this test context has no model client'))

const model: JobContext['model'] = {
  stream: () => {
    throw new Error('this test context has no model client')
  },
  generate: noModel,
  lookupGeneration: noModel,
}

const noHttp = () =>
  Promise.reject(new Error('this test context has no http client'))

const http: JobContext['http'] = {
  request: noHttp,
  get: noHttp,
  getCached: noHttp,
  close: () => Promise.resolve(),
}

const noSources = () =>
  Promise.reject(new Error('this test context has no sources'))

const sources: JobContext['sources'] = {
  fetch: noSources,
  fetchRaw: noSources,
  parse: () => {
    throw new Error('this test context has no sources')
  },
}

const noRawStore = () =>
  Promise.reject(new Error('this test context has no raw store'))

const rawStore: JobContext['rawStore'] = {
  put: noRawStore,
  get: noRawStore,
  sameAsLast: noRawStore,
  latest: noRawStore,
}

const db = new Proxy(
  {},
  {
    get() {
      throw new Error('this test context has no database')
    },
  },
) as unknown as JobContext['db']

export type TestJobContext = JobContext & {
  /** The memory store `run` writes to. */
  runStore: MemoryRunStore
  /** Waits for `run`'s writes, closes the run as succeeded and returns it. */
  closeRun(): Promise<StoredRun>
}

/**
 * A job context for tests. Pass `http`, `sources`, `db` or `rawStore` when
 * the job uses them. `run` writes to a memory store with no secrets.
 */
export function testJobContext(
  overrides: Partial<JobContext> = {},
): TestJobContext {
  const logger =
    overrides.logger ??
    createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
  const signal = overrides.signal ?? new AbortController().signal
  const jobId = overrides.jobId ?? 'job-test'
  const runStore = createMemoryRunStore()
  const now = Date.now()
  const runId = runStore.open({
    jobId,
    job: 'test',
    source: null,
    dataset: null,
    trigger: 'cron',
    startedBy: null,
    params: {},
    attempt: 1,
    startedAt: new Date(now),
    expiresAt: new Date(now + 900_000),
  })
  const handle = createRunLog({
    store: runStore,
    runId,
    redactor: createRedactor({}).forRun(),
    logger,
    signal,
    attempt: 1,
  })
  return {
    logger,
    jobId,
    retryCount: 0,
    signal,
    http,
    sources,
    db,
    rawStore,
    send: refuseSend,
    model,
    settings: DEFAULT_JOB_SETTINGS,
    run: handle.log,
    ...overrides,
    runStore,
    async closeRun() {
      await handle.flush()
      await handle.close(
        { threw: false, error: undefined, aborted: false },
        signal,
      )
      const stored = await runStore.get(await runId)
      if (stored === undefined) throw new Error('the test run is missing')
      return stored
    },
  }
}

/** A runtime for a runner in tests: no http, sources, database or raw store, a memory run store and no secrets. */
export function testJobRuntime(
  overrides: Partial<Omit<JobRuntime, 'runStore'>> = {},
): JobRuntime & { runStore: MemoryRunStore } {
  return {
    http,
    sources,
    db,
    rawStore,
    redactor: createRedactor({}),
    ...overrides,
    runStore: createMemoryRunStore(),
  }
}
