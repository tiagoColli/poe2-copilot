import { resolve } from 'node:path'
import {
  createHttpClient,
  createLogger,
  type Clock,
  type HttpClient,
} from '@poe2/core'
import { createMemoryHttpCacheStore } from '@poe2/core/http-cache-testing'
import { createPlaybackAgent } from '@poe2/core/http-snapshots'
import { sourceSettings, type SourceAdapter } from './define.ts'
import { fixturesDir } from './fixtures.ts'

export type ReplayClient<S extends string> = {
  http: HttpClient<S>
  close: () => Promise<void>
}

/**
 * The real client over one recorded fixture, with a memory cache and no
 * network. `file` is relative to this package's fixtures folder, or absolute.
 */
export async function replayClient<const A extends readonly SourceAdapter[]>(
  file: string,
  { adapters, clock }: { adapters: A; clock?: Clock },
): Promise<ReplayClient<A[number]['name']>> {
  const agent = await createPlaybackAgent(resolve(fixturesDir, file))
  try {
    const http = createHttpClient<A[number]['name']>({
      config: { HTTP_CONTACT: 'replay@example.com', HTTP_MAX_WAIT_MS: 30000 },
      logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
      sources: sourceSettings(adapters),
      dispatcher: agent,
      cache: { store: createMemoryHttpCacheStore() },
      ...(clock === undefined ? {} : { clock }),
    })
    return { http, close: () => agent.close() }
  } catch (error) {
    await agent.close()
    throw error
  }
}
