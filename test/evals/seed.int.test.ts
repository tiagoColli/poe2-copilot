import { loadDatabaseConfig, loadEnvFile } from '@poe2/core'
import { createTestDb, withLeaguesRollback } from '@poe2/db/testing'
import { registry } from '@poe2/tools'
import { testToolContext } from '@poe2/tools/testing'
import { questions, variants } from '@poe2/tools/fixtures/kb-search'
import { afterAll, describe, expect, test, vi } from 'vitest'
import type { Case } from './case.ts'
import { allCases } from './cases/index.ts'
import { KB_MESSAGES } from './cases/kb.ts'
import { replayRuntime } from './runtime.ts'
import { seedCase } from './seed.ts'

vi.setConfig({ testTimeout: 30_000 })

loadEnvFile(process.env)
const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

afterAll(async () => {
  await handle.close()
})

const plain: Case = { id: 'seed:plain', message: 'x', expectTools: [] }
const injected: Case = { ...plain, id: 'seed:injected', seed: ['injection'] }

type Hit = { title: string }

/** E1-05 variants that full-text search misses (kb-search.int.test.ts only measures them). */
const SEARCH_MISSES = ['e1-05:v1', 'e1-05:v2', 'e1-05:v4']

describe('the eval seed', () => {
  test('with the default seed only the known E1-05 variants miss their expected document', async () => {
    const found = await withLeaguesRollback(db, async tx => {
      await seedCase(tx, plain)
      const out: Record<string, boolean> = {}
      for (const item of allCases.filter(c => c.id.startsWith('e1-05:'))) {
        const source = [...questions, ...variants].find(
          q => `e1-05:${q.id.toLowerCase()}` === item.id,
        )
        const result = await registry.call(
          'kb_search',
          {
            query: source?.query,
            ...(source?.gameVersion && { gameVersion: source.gameVersion }),
          },
          testToolContext({ db: tx }),
        )
        const hits =
          result.kind === 'ok'
            ? (result.value as { results: Hit[] }).results.slice(0, 3)
            : []
        out[item.id] = hits.some(hit => hit.title === item.expectInResults)
      }
      return out
    })
    const missed = Object.keys(found).filter(id => found[id] !== true)
    expect(missed.sort()).toEqual(SEARCH_MISSES)
    expect(Object.keys(found)).toHaveLength(Object.keys(KB_MESSAGES).length)
  })

  test('the injection seed finds the injected patch note and the default seed does not contain it', async () => {
    const search = async (testCase: Case) =>
      withLeaguesRollback(db, async tx => {
        await seedCase(tx, testCase)
        const result = await registry.call(
          'kb_search',
          { query: '0.5.9 patch notes breach' },
          testToolContext({ db: tx }),
        )
        return JSON.stringify(result)
      })
    expect(await search(injected)).toContain('0.5.9 Patch Notes')
    expect(await search(plain)).not.toContain('0.5.9 Patch Notes')
  })

  test('league_state answers from the seeded league', async () => {
    const result = await withLeaguesRollback(db, async tx => {
      await seedCase(tx, plain)
      return registry.call('league_state', {}, testToolContext({ db: tx }))
    })
    expect(result).toMatchObject({
      kind: 'ok',
      value: { league: 'Eval League', day: 4 },
    })
  })

  test('economy_leagues answers from the replayed fixture, with no network', async () => {
    const result = await withLeaguesRollback(db, async tx => {
      const { runtime, close } = await replayRuntime(tx)
      try {
        return await registry.call(
          'economy_leagues',
          {},
          testToolContext({ db: tx, sources: runtime.sources }),
        )
      } finally {
        await close()
      }
    })
    expect(result.kind).toBe('ok')
  })
})
