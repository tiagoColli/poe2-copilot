import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createLogger, loadDatabaseConfig, loadEnvFile } from '@poe2/core'
import {
  gameVersions,
  leagues,
  linkGameVersions,
  setGameVersion,
  upsertDoc,
  type Db,
} from '@poe2/db'
import { createTestDb, withLeaguesRollback } from '@poe2/db/testing'
import { afterAll, describe, test, vi } from 'vitest'
import { docs, versions } from '../fixtures/kb-search/corpus.ts'
import { registry } from '../index.ts'
import { leagueStateOf } from '../league-state.ts'
import { testToolContext } from '../test-context.ts'

loadEnvFile(process.env)
const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

vi.setConfig({ testTimeout: 30_000 })

afterAll(async () => {
  await handle.close()
})

const silent = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
const OUT = join(import.meta.dirname, '../../../shapes/src/fixtures/outputs')

function save(file: string, value: unknown): void {
  writeFileSync(join(OUT, file), `${JSON.stringify(value, null, 2)}\n`)
}

/**
 * Rewrites the two recorded results from the real handlers, over the synthetic
 * corpus and one public league row. Run on purpose:
 * `RECORD_FIXTURES=1 pnpm test:integration -- packages/tools/src/outputs/record`
 */
describe.skipIf(process.env['RECORD_FIXTURES'] !== '1')(
  'recording the tool results',
  () => {
    test('league_state', async () => {
      await withLeaguesRollback(db, async (tx: Db) => {
        await tx.execute(
          "select pg_advisory_xact_lock(hashtext('game_versions'))",
        )
        await tx.insert(gameVersions).values({
          version: '0.5.5',
          releasedAt: new Date('2026-09-02T22:36:00Z'),
          releasedAtEstimated: false,
        })
        await tx.insert(leagues).values({
          name: 'Forbidden Rites',
          realm: 'poe2',
          active: true,
          startsAt: new Date('2026-09-04T20:00:00Z'),
          startsAtEstimated: false,
          lastSeenAt: new Date('2026-09-01T10:00:00Z'),
        })
        await linkGameVersions(tx)
        save(
          'league-state.json',
          await leagueStateOf(tx, {}, new Date('2026-09-15T12:00:00Z')),
        )
      })
    })

    test('kb_search', async () => {
      const { withRollback } = await import('@poe2/db/testing')
      await withRollback(db, async tx => {
        for (const { label, releasedAt } of versions) {
          await setGameVersion(tx, label, releasedAt, silent)
        }
        for (const doc of docs) await upsertDoc(tx, doc)
        const result = await registry.call(
          'kb_search',
          { query: 'stash tab flickered' },
          testToolContext({ db: tx }),
        )
        if (result.kind !== 'ok')
          throw new Error(`kb_search gave ${result.kind}`)
        save('kb-search.json', result.value)
      })
    })
  },
)
