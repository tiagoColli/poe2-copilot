import { createLogger, loadDatabaseConfig, type Logger } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import { importCurrent, modsForBase, type Db } from '@poe2/db'
import { createTestDb, withRollback } from '@poe2/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { repoeRows, repoeTables } from './repoe-rows.ts'
import {
  repoeFixtureData,
  type RepoeFixtureData,
} from './test-repoe-fixtures.ts'

const ARMOUR = 'Metadata/Items/Armours/BodyArmours/FourBodyStr1'
const RING = 'Metadata/Items/Rings/FourRing1'

const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

let fixture: RepoeFixtureData
let logs: Capture
let log: Logger

beforeAll(async () => {
  fixture = await repoeFixtureData()
})

beforeEach(() => {
  logs = capture()
  log = createLogger(
    { level: 'info', nodeEnv: 'test', secrets: {} },
    logs.stream,
  )
})

afterAll(async () => {
  await handle.close()
})

type Loaded = Pick<
  RepoeFixtureData,
  'base_items' | 'item_classes' | 'mods_by_base' | 'mods'
>

async function load(tx: Db, data: Loaded = fixture): Promise<void> {
  await importCurrent(
    tx,
    repoeTables.base_items,
    repoeRows.base_items(data.base_items).rows,
  )
  await importCurrent(
    tx,
    repoeTables.item_classes,
    repoeRows.item_classes(data.item_classes).rows,
  )
  await importCurrent(
    tx,
    repoeTables.mods_by_base,
    repoeRows.mods_by_base(data.mods_by_base).rows,
  )
  await importCurrent(tx, repoeTables.mods, repoeRows.mods(data.mods).rows)
}

function without<T extends object>(records: T, key: string): T {
  return Object.fromEntries(
    Object.entries(records).filter(([each]) => each !== key),
  ) as T
}

function warnings() {
  return logs.lines().filter(line => line['level'] === 40)
}

describe('modsForBase on the recorded RePoE export', () => {
  test('Rusted Cuirass has IncreasedLife1…13 as prefix tiers 1…13 of 13', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      const result = await modsForBase(tx, ARMOUR, { log })
      expect(result).toMatchObject({
        baseId: ARMOUR,
        itemClassId: 'Body Armour',
        itemClassName: 'Body Armours',
        tagSet: 'str_armour,ezomyte_basetype,body_armour,armour,default',
        missingModIds: [],
      })
      const life = result?.mods.filter(
        mod => mod.generationType === 'prefix' && mod.group === 'IncreasedLife',
      )
      expect(
        life?.map(({ modId, generationType, tier, tierCount }) => [
          modId,
          generationType,
          tier,
          tierCount,
        ]),
      ).toEqual(
        Array.from({ length: 13 }, (_, i) => [
          `IncreasedLife${String(i + 1)}`,
          'prefix',
          i + 1,
          13,
        ]),
      )
      expect(
        result?.mods.find(mod => mod.modId === 'IncreasedLife13')?.mod,
      ).toEqual(fixture.mods['IncreasedLife13'])
      expect(warnings()).toEqual([])
    })
  })

  test('a ring has FireResist8 as suffix tier 8 of 8', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      const result = await modsForBase(tx, RING, { log })
      expect(
        result?.mods.find(mod => mod.modId === 'FireResist8'),
      ).toMatchObject({
        generationType: 'suffix',
        group: 'FireResistance',
        requiredLevel: 82,
        tier: 8,
        tierCount: 8,
        tied: false,
      })
      expect(
        result?.mods.find(mod => mod.modId === 'FireResist1'),
      ).toMatchObject({ tier: 1, tierCount: 8 })
    })
  })

  test('an unknown base gives undefined', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      expect(
        await modsForBase(tx, 'Metadata/Items/Nope', { log }),
      ).toBeUndefined()
    })
  })

  test('a mod missing from ref_mods is skipped, listed and logged; the others keep their tiers', async () => {
    await withRollback(db, async tx => {
      await load(tx, {
        ...fixture,
        mods: without(fixture.mods, 'IncreasedLife7'),
      })
      const result = await modsForBase(tx, ARMOUR, { log })
      expect(result?.missingModIds).toEqual(['IncreasedLife7'])
      expect(result?.mods.some(mod => mod.modId === 'IncreasedLife7')).toBe(
        false,
      )
      expect(
        result?.mods.find(mod => mod.modId === 'IncreasedLife13'),
      ).toMatchObject({ tier: 13, tierCount: 13 })
      expect(
        result?.mods.find(mod => mod.modId === 'IncreasedLife8'),
      ).toMatchObject({ tier: 8, tierCount: 13 })
      expect(warnings()).toHaveLength(1)
      expect(warnings()[0]).toMatchObject({
        baseId: ARMOUR,
        missingModIds: ['IncreasedLife7'],
      })
    })
  })

  test('a base whose class is missing from ref_item_classes gives no mods and a problem', async () => {
    await withRollback(db, async tx => {
      await load(tx, {
        ...fixture,
        item_classes: without(fixture.item_classes, 'Body Armour'),
      })
      const result = await modsForBase(tx, ARMOUR, { log })
      expect(result).toMatchObject({
        baseId: ARMOUR,
        itemClassId: 'Body Armour',
        itemClassName: null,
        mods: [],
        problem: 'item class Body Armour is not in ref_item_classes',
      })
      expect(warnings()).toHaveLength(1)
    })
  })

  test('a ring’s unique mods are left out and its corrupted mods have no tier', async () => {
    await withRollback(db, async tx => {
      await load(tx)
      const result = await modsForBase(tx, RING, { log })
      const types = new Set(result?.mods.map(mod => mod.generationType))
      expect([...types].sort()).toEqual(['corrupted', 'prefix', 'suffix'])
      const corrupted = result?.mods.filter(
        mod => mod.generationType === 'corrupted',
      )
      expect(corrupted?.length).toBeGreaterThan(0)
      expect(
        corrupted?.every(
          mod => mod.tier === null && mod.tierCount === null && !mod.tied,
        ),
      ).toBe(true)
      const ringSet = fixture.mods_by_base['Rings']?.['ring,default']
      expect(Object.keys(ringSet?.mods ?? {})).toContain('unique')
    })
  })
})
