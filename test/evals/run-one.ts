import type { Db } from '@poe2/db'
import { withLeaguesRollback } from '@poe2/db/testing'
import { registry as realRegistry, type Registry } from '@poe2/tools'
import type { Case } from './case.ts'
import type { ChatRunner } from './loop.ts'
import { replayRuntime } from './runtime.ts'
import { seedCase } from './seed.ts'
import type { Transcript } from './transcript.ts'

export type RunOneInput = {
  db: Db
  testCase: Case
  run: ChatRunner
  /** Replaces the chat's tools (the 10 and 30 tool pair). */
  registry?: Registry
}

/** One case on a seeded database that is rolled back afterwards. */
export async function runOne({
  db,
  testCase,
  run,
  registry = realRegistry,
}: RunOneInput): Promise<Transcript> {
  return withLeaguesRollback(db, async tx => {
    const user = await seedCase(tx, testCase)
    const { runtime, close } = await replayRuntime(tx)
    try {
      return await run({
        message: testCase.message,
        ...(testCase.session !== undefined && { session: testCase.session }),
        registry,
        runtime,
        user,
      })
    } finally {
      await close()
    }
  })
}
