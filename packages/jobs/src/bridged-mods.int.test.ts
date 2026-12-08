import { createLogger, loadDatabaseConfig, type Logger } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import {
  bridgedMods,
  importCurrent,
  rebuildStatBridge,
  type Db,
} from '@poe2/db'
import { createTestDb, withRollback } from '@poe2/db/testing'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { repoeRows, repoeTables } from './repoe-rows.ts'
import {
  repoeFixtureData,
  type RepoeFixtureData,
} from './test-repoe-fixtures.ts'
import {
  trade2FixtureData,
  type Trade2FixtureData,
} from './test-trade2-fixtures.ts'
import { trade2Rows, trade2Tables } from './trade2-rows.ts'

const ARMOUR = 'Metadata/Items/Armours/BodyArmours/FourBodyStr1'
const CLUB =
  'Metadata/Items/Weapons/OneHandWeapons/OneHandMaces/FourOneHandMace1'
const LIFE = 'explicit.stat_3299347043'
const PHYSICAL = 'crafted.stat_1940865751'

const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

let repoe: RepoeFixtureData
let trade2: Trade2FixtureData
const log: Logger = createLogger(
  { level: 'info', nodeEnv: 'test', secrets: {} },
  capture().stream,
)

beforeAll(async () => {
  repoe = await repoeFixtureData()
  trade2 = await trade2FixtureData()
})

afterAll(async () => {
  await handle.close()
})

async function load(
  tx: Db,
  baseItems: RepoeFixtureData['base_items'] = repoe.base_items,
): Promise<void> {
  await importCurrent(
    tx,
    repoeTables.base_items,
    repoeRows.base_items(baseItems).rows,
  )
  for (const dataset of [
    'item_classes',
    'mods_by_base',
    'mods',
    'stat_translations',
    'stat_value_handlers',
  ] as const) {
    const transform = repoeRows[dataset] as (data: unknown) => {
      rows: Parameters<typeof importCurrent>[2]
    }
    await importCurrent(
      tx,
      repoeTables[dataset],
      transform(repoe[dataset]).rows,
    )
  }
  await importCurrent(
    tx,
    trade2Tables.stats,
    trade2Rows.stats(trade2.stats).rows,
  )
  const rebuilt = await rebuildStatBridge(tx)
  if (rebuilt.status !== 'rebuilt') throw new Error('bridge not rebuilt')
}

function lifeRange(modId: string): [number, number] {
  const mod = repoe.mods[modId] as { stats: { min: number; max: number }[] }
  const [stat] = mod.stats
  if (stat === undefined) throw new Error(`no stat on ${modId}`)
  return [stat.min, stat.max]
}

describe('bridgedMods on the recorded exports', () => {
  test('a trade stat id and a base id give the mods on that base with their tier', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      const result = await bridgedMods(
        tx,
        { tradeStatId: LIFE, base: { id: ARMOUR } },
        { log },
      )
      expect(result).toMatchObject({
        tradeStatId: LIFE,
        status: 'matched',
        reason: null,
        tradeTexts: ['# to maximum Life'],
        stats: [
          {
            repoeStatIds: 'base_maximum_life',
            method: 'listed',
            text: '# to maximum Life',
          },
        ],
        base: { baseId: ARMOUR, name: 'Rusted Cuirass' },
      })
      expect(result.problem).toBeUndefined()
      const life = result.mods.filter(
        mod => mod.group === 'IncreasedLife' && mod.generationType === 'prefix',
      )
      expect(
        result.mods.find(mod => mod.modId === 'CorruptionIncreasedLife1'),
      ).toMatchObject({ generationType: 'corrupted', tier: null })
      expect(
        life.map(mod => [mod.modId, mod.tier, mod.tierCount, mod.fit]),
      ).toEqual(
        Array.from({ length: 13 }, (_, i) => [
          `IncreasedLife${String(i + 1)}`,
          i + 1,
          13,
          null,
        ]),
      )
      expect(life[0]?.ranges).toEqual([
        {
          statId: 'base_maximum_life',
          min: lifeRange('IncreasedLife1')[0],
          max: lifeRange('IncreasedLife1')[1],
        },
      ])
      expect(
        result.mods.every(mod => mod.statIds.includes('base_maximum_life')),
      ).toBe(true)
    })
  })

  test('a value narrows to the fitting tiers', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      const [low, high] = lifeRange('IncreasedLife5')
      const value = Math.round((low + high) / 2)
      const result = await bridgedMods(
        tx,
        { tradeStatId: LIFE, values: [value], base: { id: ARMOUR } },
        { log },
      )
      const fitting = Array.from(
        { length: 13 },
        (_, i) => `IncreasedLife${String(i + 1)}`,
      ).filter(modId => {
        const [min, max] = lifeRange(modId)
        return value >= min && value <= max
      })
      expect(fitting).toContain('IncreasedLife5')
      expect(
        result.mods
          .filter(
            mod =>
              mod.group === 'IncreasedLife' && mod.generationType === 'prefix',
          )
          .map(mod => [mod.modId, mod.fit]),
      ).toEqual(fitting.map(modId => [modId, true]))
    })
  })

  test('two values of an Adds # to # line narrow by both stats', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      const mod = repoe.mods['LocalAddedPhysicalDamage3'] as {
        stats: { min: number; max: number }[]
      }
      const values = mod.stats.map(stat => stat.max)
      const result = await bridgedMods(
        tx,
        { tradeStatId: PHYSICAL, values, base: { id: CLUB } },
        { log },
      )
      const ids = result.mods.map(each => each.modId)
      expect(ids).toContain('LocalAddedPhysicalDamage3')
      expect(ids).not.toContain('LocalAddedPhysicalDamage1')
      for (const each of result.mods) expect(each.fit).toBe(true)
    })
  })

  test('a base name gives the same answer as its id', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      const byId = await bridgedMods(
        tx,
        { tradeStatId: LIFE, base: { id: ARMOUR } },
        { log },
      )
      const byName = await bridgedMods(
        tx,
        { tradeStatId: LIFE, base: { name: 'Rusted Cuirass' } },
        { log },
      )
      expect(byName).toEqual(byId)
    })
  })

  test('a base name used by two bases is refused', async () => {
    await withRollback(db, async tx => {
      const armour = repoe.base_items[ARMOUR]
      if (armour === undefined) throw new Error('no armour base')
      await load(tx, {
        ...repoe.base_items,
        [`${ARMOUR}Copy`]: armour,
      })
      const result = await bridgedMods(
        tx,
        { tradeStatId: LIFE, base: { name: 'Rusted Cuirass' } },
        { log },
      )
      expect(result).toMatchObject({
        status: 'matched',
        base: null,
        mods: [],
        problem: '2 item bases are named Rusted Cuirass',
      })
    })
  })

  test('no base gives the bridged stats and no mods', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      const result = await bridgedMods(tx, { tradeStatId: LIFE }, { log })
      expect(result).toMatchObject({
        status: 'matched',
        base: null,
        mods: [],
        stats: [{ repoeStatIds: 'base_maximum_life' }],
      })
    })
  })

  test('an unmatched or unknown trade id gives no mods and says why', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      expect(
        await bridgedMods(
          tx,
          { tradeStatId: 'rune.stat_2280525771', base: { id: ARMOUR } },
          { log },
        ),
      ).toEqual({
        tradeStatId: 'rune.stat_2280525771',
        status: 'unmatched',
        reason: 'no-match',
        tradeTexts: ['Bonded: # to maximum Life'],
        stats: [],
        base: null,
        mods: [],
      })
      expect(
        await bridgedMods(
          tx,
          { tradeStatId: 'explicit.stat_0', base: { id: ARMOUR } },
          { log },
        ),
      ).toMatchObject({ status: 'unknown', reason: null, mods: [] })
    })
  })

  test('an unknown base id is a problem, not an empty list', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      expect(
        await bridgedMods(
          tx,
          { tradeStatId: LIFE, base: { id: 'Metadata/Items/Nope' } },
          { log },
        ),
      ).toMatchObject({
        status: 'matched',
        mods: [],
        problem: 'no base Metadata/Items/Nope',
      })
    })
  })
})
