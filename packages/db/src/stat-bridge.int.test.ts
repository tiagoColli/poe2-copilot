import { asc, sql } from 'drizzle-orm'
import { afterAll, describe, expect, test, vi } from 'vitest'
import { createDb, type Db } from './client.ts'
import { migrateDatabase } from './migrate.ts'
import { importCurrent, type ImportRow } from './reference.ts'
import {
  refMods,
  refStatTranslations,
  refTradeStats,
  statBridge,
} from './schema/index.ts'
import {
  rebuildStatBridge,
  STAT_BRIDGE_LOCK,
  statBridgeReport,
} from './stat-bridge.ts'
import { testConfig } from './test-databases.ts'
import { createScratchDatabase } from './test-scratch-db.ts'
import { createTestDb, withRollback } from './testing.ts'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 })

const handle = createTestDb(testConfig())
const { db } = handle

afterAll(async () => {
  await handle.close()
})

type Translation = {
  ids: string[]
  English: {
    condition: object[]
    format: string[]
    index_handlers: string[][]
    string: string
  }[]
  trade_stats?: { id: string; text: string; type: string }[]
}

function translation(
  ids: string[],
  string: string,
  tradeIds: string[] = [],
): ImportRow<typeof refStatTranslations> {
  const data: Translation = {
    ids,
    English: [
      {
        condition: ids.map(() => ({})),
        format: ids.map(() => '#'),
        index_handlers: ids.map(() => []),
        string,
      },
    ],
  }
  if (tradeIds.length > 0) {
    data.trade_stats = tradeIds.map(id => ({
      id,
      text: string.replace(/\{\d+\}/g, '#'),
      type: id.split('.')[0] ?? '',
    }))
  }
  return { statIds: ids.join(','), data }
}

function tradeStat(
  statId: string,
  text: string,
): ImportRow<typeof refTradeStats> {
  const group = statId.split('.')[0] ?? ''
  return {
    statId,
    text,
    data: {
      group: { id: group, label: null },
      entry: { id: statId, text, type: group },
    },
  }
}

function mod(modId: string, ...statIds: string[]): ImportRow<typeof refMods> {
  return {
    modId,
    data: {
      domain: 'item',
      generation_type: 'prefix',
      type: modId,
      required_level: 1,
      stats: statIds.map(id => ({ id, min: 1, max: 2 })),
    },
  }
}

const LIFE = 'base_maximum_life'
const TRAP = 'trap_damage_+%'

const inputs = {
  translations: [
    translation([LIFE], '{0} to maximum Life', [
      'explicit.stat_3299347043',
      'implicit.stat_3299347043',
    ]),
    translation([TRAP], '{0}% increased [Trap] Damage'),
  ],
  tradeStats: [
    tradeStat('explicit.stat_3299347043', '# to maximum Life'),
    tradeStat('implicit.stat_3299347043', '# to maximum Life'),
    tradeStat('fractured.stat_3299347043', '# to maximum Life'),
    tradeStat('rune.stat_2280525771', 'Bonded: # to maximum Life'),
  ],
  mods: [mod('IncreasedLife1', LIFE), mod('TrapDamageOnWeapon1', TRAP)],
}

type Inputs = typeof inputs

async function load(
  tx: Db,
  data: Inputs = inputs,
  { keepBridge = false } = {},
): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${STAT_BRIDGE_LOCK})`)
  if (!keepBridge) await tx.delete(statBridge)
  await importCurrent(tx, refStatTranslations, data.translations, {
    allowEmpty: true,
  })
  await importCurrent(tx, refTradeStats, data.tradeStats, { allowEmpty: true })
  await importCurrent(tx, refMods, data.mods, { allowEmpty: true })
}

async function stored(tx: Db) {
  return tx
    .select({
      tradeStatId: statBridge.tradeStatId,
      tradeGroup: statBridge.tradeGroup,
      repoeStatIds: statBridge.repoeStatIds,
      method: statBridge.method,
      reason: statBridge.reason,
      tradeTexts: statBridge.tradeTexts,
      repoeText: statBridge.repoeText,
    })
    .from(statBridge)
    .orderBy(asc(statBridge.tradeStatId), asc(statBridge.repoeStatIds))
}

describe('rebuildStatBridge', () => {
  test('rebuild writes one row per link with its trade2 group, built only from the reference tables', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      const result = await rebuildStatBridge(tx)
      expect(result).toMatchObject({
        status: 'rebuilt',
        rows: 5,
        inserted: 5,
        deleted: 0,
        unchanged: 0,
      })
      expect(await stored(tx)).toEqual([
        {
          tradeStatId: 'explicit.stat_3299347043',
          tradeGroup: 'explicit',
          repoeStatIds: LIFE,
          method: 'listed',
          reason: null,
          tradeTexts: ['# to maximum Life'],
          repoeText: '# to maximum Life',
        },
        {
          tradeStatId: 'fractured.stat_3299347043',
          tradeGroup: 'fractured',
          repoeStatIds: LIFE,
          method: 'hash',
          reason: null,
          tradeTexts: ['# to maximum Life'],
          repoeText: '# to maximum Life',
        },
        {
          tradeStatId: 'implicit.stat_3299347043',
          tradeGroup: 'implicit',
          repoeStatIds: LIFE,
          method: 'listed',
          reason: null,
          tradeTexts: ['# to maximum Life'],
          repoeText: '# to maximum Life',
        },
        {
          tradeStatId: 'rune.stat_2280525771',
          tradeGroup: 'rune',
          repoeStatIds: null,
          method: null,
          reason: 'no-match',
          tradeTexts: ['Bonded: # to maximum Life'],
          repoeText: null,
        },
        {
          tradeStatId: null,
          tradeGroup: null,
          repoeStatIds: TRAP,
          method: null,
          reason: 'no-match',
          tradeTexts: null,
          repoeText: '#% increased Trap Damage',
        },
      ])
    })
  })

  test('a second rebuild with the same inputs writes nothing', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      await rebuildStatBridge(tx)
      await tx.execute(
        sql`update stat_bridge set updated_at = '2000-01-01T00:00:00Z'`,
      )
      const before = await tx.select().from(statBridge).orderBy(statBridge.id)
      const result = await rebuildStatBridge(tx)
      expect(result).toMatchObject({
        status: 'rebuilt',
        inserted: 0,
        deleted: 0,
        unchanged: 5,
      })
      expect(await tx.select().from(statBridge).orderBy(statBridge.id)).toEqual(
        before,
      )
    })
  })

  test('a translation that lists fewer trade ids: only the rows that changed are rewritten', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      await rebuildStatBridge(tx)
      await load(
        tx,
        {
          ...inputs,
          translations: [
            translation([LIFE], '{0} to maximum Life', [
              'explicit.stat_3299347043',
            ]),
            ...inputs.translations.slice(1),
          ],
        },
        { keepBridge: true },
      )
      const result = await rebuildStatBridge(tx)
      expect(result).toMatchObject({
        status: 'rebuilt',
        deleted: 1,
        inserted: 1,
        unchanged: 4,
      })
      expect(
        (await stored(tx)).filter(
          row => row.tradeStatId === 'implicit.stat_3299347043',
        ),
      ).toMatchObject([{ repoeStatIds: LIFE, method: 'hash' }])
    })
  })

  test('with no trade stats or no stat translations the rebuild is skipped and the table left as it was', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      await rebuildStatBridge(tx)
      const before = await stored(tx)
      await importCurrent(tx, refTradeStats, [], { allowEmpty: true })
      expect(await rebuildStatBridge(tx)).toEqual({
        status: 'skipped',
        reason: 'no-trade-stats',
      })
      await importCurrent(tx, refStatTranslations, [], { allowEmpty: true })
      expect(await rebuildStatBridge(tx)).toEqual({
        status: 'skipped',
        reason: 'no-stat-translations',
      })
      expect(await stored(tx)).toEqual(before)
    })
  })

  test('more rows than one chunk are all written, then all rewritten', async () => {
    await withRollback(db, async tx => {
      const many = Array.from({ length: 2500 }, (_, i) =>
        tradeStat(
          `skill.skill_${String(i).padStart(4, '0')}`,
          `Grants Skill ${String(i)}`,
        ),
      )
      await load(tx, { ...inputs, tradeStats: [...inputs.tradeStats, ...many] })
      const result = await rebuildStatBridge(tx)
      expect(result).toMatchObject({ rows: 2505, inserted: 2505 })
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(statBridge)
      expect(count?.n).toBe(2505)
      await load(
        tx,
        {
          ...inputs,
          tradeStats: [
            ...inputs.tradeStats,
            ...many.map(row => ({ ...row, text: `${row.text} again` })),
          ],
        },
        { keepBridge: true },
      )
      expect(await rebuildStatBridge(tx)).toMatchObject({
        deleted: 2500,
        inserted: 2500,
        unchanged: 5,
      })
    })
  })
})

describe('stat_bridge table', () => {
  test('the table refuses a row with neither side, a link without a method and an unmatched row without a reason', async () => {
    const attempts = [
      { method: null, reason: 'no-match' },
      {
        tradeStatId: 'explicit.stat_1',
        tradeGroup: 'explicit',
        repoeStatIds: LIFE,
        reason: null,
      },
      { tradeStatId: 'explicit.stat_1', tradeGroup: 'explicit', reason: null },
      { tradeStatId: 'explicit.stat_1', reason: 'no-match' },
      { repoeStatIds: LIFE, method: 'listed' },
      { repoeStatIds: LIFE, reason: 'guess' },
    ]
    for (const values of attempts) {
      await withRollback(db, async tx => {
        await expect(
          tx
            .insert(statBridge)
            .values(values as typeof statBridge.$inferInsert),
          JSON.stringify(values),
        ).rejects.toThrow()
      })
    }
  })

  test('the same pair twice is refused, nulls included', async () => {
    await withRollback(db, async tx => {
      await tx.delete(statBridge)
      const row = { repoeStatIds: TRAP, reason: 'no-match' as const }
      await tx.insert(statBridge).values(row)
      await expect(tx.insert(statBridge).values(row)).rejects.toThrow()
    })
  })
})

describe('statBridgeReport', () => {
  test('statBridgeReport matches the rebuild’s report', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      const result = await rebuildStatBridge(tx)
      if (result.status !== 'rebuilt') throw new Error('not rebuilt')
      const report = await statBridgeReport(tx)
      expect(report.trade).toEqual(result.report.trade)
      expect(report.repoeUnmatched).toBe(result.report.repoe.unmatched)
      expect(report.trade['rune']).toEqual({
        ids: 1,
        matched: 0,
        unmatched: 1,
        listed: 0,
        hash: 0,
        text: 0,
        rate: 0,
      })
      expect(report.trade['explicit']?.rate).toBe(1)
    })
  })
})

describe('rebuild lock', () => {
  test('a rebuild waiting on the lock reads the inputs committed while it waited', async () => {
    const scratch = await createScratchDatabase()
    const first = createDb(scratch.url, { key: 'scratch' })
    const second = createDb(scratch.url, { key: 'scratch' })
    try {
      await migrateDatabase(scratch.url)
      const { pending } = await first.db.transaction(async tx => {
        await tx.execute(sql`select pg_advisory_xact_lock(${STAT_BRIDGE_LOCK})`)
        const started = rebuildStatBridge(second.db)
        await vi.waitFor(
          async () => {
            const waiting = await tx.execute<{ n: number }>(
              sql`select count(*)::int as n from pg_locks
                  where locktype = 'advisory' and not granted
                  and database = (select oid from pg_database where datname = current_database())`,
            )
            expect(waiting.rows[0]?.n).toBe(1)
          },
          { timeout: 10_000, interval: 50 },
        )
        await load(tx)
        return { pending: started }
      })
      expect(await pending).toMatchObject({ status: 'rebuilt', rows: 5 })
    } finally {
      await first.close()
      await second.close()
      await scratch.drop()
    }
  })
})
