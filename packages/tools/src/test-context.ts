import { createLogger } from '@poe2/core'
import type { ToolContext } from './define.ts'

const missing = () => new Error('this test context has no sources')

const noSources: ToolContext['sources'] = {
  fetch: () => Promise.reject(missing()),
  fetchRaw: () => Promise.reject(missing()),
  parse: () => {
    throw missing()
  },
}

/** A tool context for tests. Pass `sources`, `db` or `jobs` when the tool uses them. */
export function testToolContext(
  overrides: Partial<ToolContext> = {},
): ToolContext {
  return {
    logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
    requestId: 'req-test',
    sources: noSources,
    db: undefined,
    jobs: undefined,
    ...overrides,
  }
}
