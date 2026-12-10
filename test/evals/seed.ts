import { createLogger } from '@poe2/core'
import {
  leagues,
  linkGameVersions,
  setGameVersion,
  upsertDoc,
  users,
  type Db,
} from '@poe2/db'
import type { ToolUser } from '@poe2/tools'
import { docs, versions } from '@poe2/tools/fixtures/kb-search'
import type { Case } from './case.ts'
import { injectedPatchNote, INJECTED_VERSION } from './cases/eval-corpus.ts'

const silent = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
const DAY_MS = 86_400_000

/**
 * Seeds one case inside the caller's rollback transaction: E1-05's versions
 * and documents, one league that started three days ago, a user for the
 * memory tool, and the injected patch note only for a case that names it.
 * Run it inside `withLeaguesRollback`, which also holds the league lock.
 */
export async function seedCase(tx: Db, testCase: Case): Promise<ToolUser> {
  await tx.execute("select pg_advisory_xact_lock(hashtext('game_versions'))")
  const withInjection = testCase.seed?.includes('injection') === true
  const labels = withInjection ? [...versions, INJECTED_VERSION] : versions
  for (const { label, releasedAt } of labels) {
    await setGameVersion(tx, label, releasedAt, silent)
  }
  for (const doc of withInjection ? [...docs, injectedPatchNote] : docs) {
    await upsertDoc(tx, doc)
  }
  await tx.insert(leagues).values({
    name: 'Eval League',
    realm: 'poe2',
    active: true,
    startsAt: new Date(Date.now() - 3 * DAY_MS),
    startsAtEstimated: false,
  })
  await linkGameVersions(tx)
  const [row] = await tx
    .insert(users)
    .values({ name: 'Eval', email: `${crypto.randomUUID()}@example.com` })
    .returning()
  if (row === undefined) throw new Error('could not seed the eval user')
  return { id: row.id, role: 'member' }
}
