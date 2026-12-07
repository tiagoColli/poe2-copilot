import { rankTiers, type Logger, type Tiered } from '@poe2/core'
import { and, eq, inArray } from 'drizzle-orm'
import type { Db } from './client.ts'
import { refBaseItems } from './schema/ref-base-items.ts'
import { refItemClasses } from './schema/ref-item-classes.ts'
import { refMods } from './schema/ref-mods.ts'
import { refModsByBase } from './schema/ref-mods-by-base.ts'

export type BaseMod = Tiered<{
  modId: string
  generationType: string
  group: string
  requiredLevel: number
}> & { mod: unknown }

export type ModsForBase = {
  baseId: string
  itemClassId: string | null
  itemClassName: string | null
  tagSet: string | null
  mods: BaseMod[]
  /** Mods the base's set names that `ref_mods` does not hold. */
  missingModIds: string[]
  problem?: string
}

const rollingTypes = ['prefix', 'suffix', 'corrupted']

type Json = Record<string, unknown>

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function baseFields(data: unknown): {
  itemClassId: string | null
  tagSet: string | null
} {
  const record = isRecord(data) ? data : {}
  const itemClass = record['item_class']
  const tags = record['tags']
  return {
    itemClassId: typeof itemClass === 'string' ? itemClass : null,
    tagSet:
      Array.isArray(tags) && tags.every(tag => typeof tag === 'string')
        ? tags.join(',')
        : null,
  }
}

function setEntries(data: unknown) {
  const mods = isRecord(data) && isRecord(data['mods']) ? data['mods'] : {}
  return rollingTypes.flatMap(generationType => {
    const groups = mods[generationType]
    if (!isRecord(groups)) return []
    return Object.entries(groups).flatMap(([group, levels]) =>
      isRecord(levels)
        ? Object.entries(levels)
            .filter(
              (entry): entry is [string, number] =>
                typeof entry[1] === 'number',
            )
            .map(([modId, requiredLevel]) => ({
              modId,
              generationType,
              group,
              requiredLevel,
            }))
        : [],
    )
  })
}

/**
 * The mods that can roll on a base (prefix, suffix and corrupted), each with
 * its tier: tier 1 is the lowest required level of its group, `tierCount`
 * the number of levels in the group, `tied` when another mod shares its
 * level. Corrupted mods have no tier. Returns undefined for an unknown base.
 */
export async function modsForBase(
  db: Db,
  baseId: string,
  { log }: { log: Logger },
): Promise<ModsForBase | undefined> {
  const [base] = await db
    .select({ data: refBaseItems.data })
    .from(refBaseItems)
    .where(eq(refBaseItems.baseId, baseId))
  if (base === undefined) return undefined
  const { itemClassId, tagSet } = baseFields(base.data)
  const empty = {
    baseId,
    itemClassId,
    itemClassName: null,
    tagSet,
    mods: [],
    missingModIds: [],
  }
  const without = (problem: string): ModsForBase => {
    log.warn({ baseId, problem }, 'mods for base')
    return { ...empty, problem }
  }
  if (itemClassId === null || tagSet === null) {
    return without('the base has no item class or tags')
  }

  const [itemClass] = await db
    .select({ data: refItemClasses.data })
    .from(refItemClasses)
    .where(eq(refItemClasses.itemClassId, itemClassId))
  const name = isRecord(itemClass?.data) ? itemClass.data['name'] : undefined
  if (typeof name !== 'string') {
    return without(`item class ${itemClassId} is not in ref_item_classes`)
  }

  const [set] = await db
    .select({ data: refModsByBase.data })
    .from(refModsByBase)
    .where(
      and(
        eq(refModsByBase.itemClassName, name),
        eq(refModsByBase.tagSet, tagSet),
      ),
    )
  if (set === undefined) {
    return {
      ...without(`no mods_by_base row for ${name} ${tagSet}`),
      itemClassName: name,
    }
  }

  const ranked = rankTiers(setEntries(set.data))
  const ids = [...new Set(ranked.map(entry => entry.modId))]
  const rows =
    ids.length === 0
      ? []
      : await db
          .select({ modId: refMods.modId, data: refMods.data })
          .from(refMods)
          .where(inArray(refMods.modId, ids))
  const byId = new Map(rows.map(row => [row.modId, row.data]))
  const missingModIds = ids.filter(id => !byId.has(id))
  if (missingModIds.length > 0) {
    log.warn({ baseId, missingModIds }, 'mods for base: mods not in ref_mods')
  }
  return {
    baseId,
    itemClassId,
    itemClassName: name,
    tagSet,
    mods: ranked
      .filter(entry => byId.has(entry.modId))
      .map(entry => ({ ...entry, mod: byId.get(entry.modId) })),
    missingModIds,
  }
}
