import { loadDatabaseConfig, loadEnvFile } from '@poe2/core'
import type { Db } from '@poe2/db'
import { createTestDb } from '@poe2/db/testing'
import type { ToolRuntime } from '@poe2/server/chat'
import { createSources, poeNinja } from '@poe2/sources'
import { replayClient } from '@poe2/sources/testing'

/** The test database, opened the way the integration tests open it. */
export function openTestDb(env: Record<string, string | undefined>) {
  loadEnvFile(env)
  return createTestDb(loadDatabaseConfig(env))
}

/** Tool runtime for one case: the case's transaction, and the poe.ninja leagues from a recorded fixture. No network. */
export async function replayRuntime(
  db: Db,
): Promise<{ runtime: ToolRuntime; close: () => Promise<void> }> {
  const client = await replayClient('poe-ninja/leagues.json', {
    adapters: [poeNinja],
  })
  return {
    runtime: { sources: createSources(client.http), db, jobs: undefined },
    close: client.close,
  }
}
