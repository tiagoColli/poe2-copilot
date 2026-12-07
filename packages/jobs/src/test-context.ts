import { createLogger } from '@poe2/core'
import type { JobContext } from './define.ts'

const noHttp = () =>
  Promise.reject(new Error('this test context has no http client'))

const http: JobContext['http'] = {
  request: noHttp,
  get: noHttp,
  getCached: noHttp,
  close: () => Promise.resolve(),
}

const sources: JobContext['sources'] = {
  fetch: () => Promise.reject(new Error('this test context has no sources')),
}

const db = new Proxy(
  {},
  {
    get() {
      throw new Error('this test context has no database')
    },
  },
) as unknown as JobContext['db']

/** A job context for tests. Pass `http`, `sources` or `db` when the job uses them. */
export function testJobContext(
  overrides: Partial<JobContext> = {},
): JobContext {
  return {
    logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
    jobId: 'job-test',
    retryCount: 0,
    signal: new AbortController().signal,
    http,
    sources,
    db,
    ...overrides,
  }
}
