import {
  ReferenceDataError,
  refAscendancies,
  refAugments,
  refBaseItems,
  refFlavour,
  refItemClasses,
  refKeywords,
  refMods,
  refModsByBase,
  refSkillGems,
  refStatsByFile,
  refStatTranslations,
  refStatValueHandlers,
  refTagDetails,
  refUniques,
  type ImportRow,
  type RefTable,
} from '@poe2/db'
import type { repoe, RepoeDataset } from '@poe2/sources'
import type { z } from 'zod'

export type RepoeData<D extends RepoeDataset> = z.output<
  (typeof repoe.endpoints)[D]['response']
>

export type RepoeRows<T extends RefTable> = {
  rows: ImportRow<T>[]
  skipped: number
  warnings: string[]
}

export const repoeTables = {
  item_classes: refItemClasses,
  base_items: refBaseItems,
  mods: refMods,
  mods_by_base: refModsByBase,
  stat_value_handlers: refStatValueHandlers,
  stat_translations: refStatTranslations,
  stats_by_file: refStatsByFile,
  uniques: refUniques,
  flavour: refFlavour,
  skill_gems: refSkillGems,
  ascendancies: refAscendancies,
  augments: refAugments,
  keywords: refKeywords,
  tag_details: refTagDetails,
} satisfies Record<RepoeDataset, RefTable>

type Data = ImportRow<RefTable>['data']

function keyed<T extends RefTable>(
  records: Readonly<Record<string, Data>>,
  key: (id: string) => Omit<ImportRow<T>, 'data'>,
): RepoeRows<T> {
  return {
    rows: Object.entries(records).map(
      ([id, data]) => ({ ...key(id), data }) as ImportRow<T>,
    ),
    skipped: 0,
    warnings: [],
  }
}

function sortedKeys(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map(key => [key, (value as Record<string, unknown>)[key]]),
  )
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, each: unknown) => sortedKeys(each))
}

function statTranslationRows(
  entries: RepoeData<'stat_translations'>,
): RepoeRows<typeof refStatTranslations> {
  const kept = new Map<string, { data: Data; json: string }>()
  const warnings: string[] = []
  let skipped = 0
  for (const entry of entries) {
    const comma = entry.ids.find(id => id.includes(','))
    if (comma !== undefined) {
      throw new ReferenceDataError(
        `repoe stat_translations: stat id "${comma}" contains a comma`,
      )
    }
    const statIds = entry.ids.join(',')
    const json = canonicalJson(entry)
    const first = kept.get(statIds)
    if (first === undefined) {
      kept.set(statIds, { data: entry, json })
      continue
    }
    skipped += 1
    if (first.json !== json) {
      warnings.push(
        `repoe stat_translations: ${statIds} is repeated with different text; the first entry is kept`,
      )
    }
  }
  return {
    rows: [...kept].map(([statIds, { data }]) => ({ statIds, data })),
    skipped,
    warnings,
  }
}

/** One pure transform per RePoE dataset: parsed data to the rows of its table. */
export const repoeRows = {
  item_classes: (data: RepoeData<'item_classes'>) =>
    keyed<typeof refItemClasses>(data, itemClassId => ({ itemClassId })),
  base_items: (data: RepoeData<'base_items'>) =>
    keyed<typeof refBaseItems>(data, baseId => ({ baseId })),
  mods: (data: RepoeData<'mods'>) =>
    keyed<typeof refMods>(data, modId => ({ modId })),
  mods_by_base: (
    data: RepoeData<'mods_by_base'>,
  ): RepoeRows<typeof refModsByBase> => ({
    rows: Object.entries(data).flatMap(([itemClassName, sets]) =>
      Object.entries(sets).map(([tagSet, set]) => ({
        itemClassName,
        tagSet,
        data: set,
      })),
    ),
    skipped: 0,
    warnings: [],
  }),
  stat_value_handlers: (data: RepoeData<'stat_value_handlers'>) =>
    keyed<typeof refStatValueHandlers>(data, handler => ({ handler })),
  stat_translations: statTranslationRows,
  stats_by_file: (data: RepoeData<'stats_by_file'>) =>
    keyed<typeof refStatsByFile>(data, template => ({ template })),
  uniques: (data: RepoeData<'uniques'>): RepoeRows<typeof refUniques> => ({
    rows: Object.values(data).map(unique => ({
      name: unique.name,
      visualId: unique.visual_identity.id,
      data: unique,
    })),
    skipped: 0,
    warnings: [],
  }),
  flavour: (data: RepoeData<'flavour'>) =>
    keyed<typeof refFlavour>(data, flavourId => ({ flavourId })),
  skill_gems: (data: RepoeData<'skill_gems'>) =>
    keyed<typeof refSkillGems>(data, gemId => ({ gemId })),
  ascendancies: (data: RepoeData<'ascendancies'>) =>
    keyed<typeof refAscendancies>(data, ascendancyId => ({ ascendancyId })),
  augments: (data: RepoeData<'augments'>) =>
    keyed<typeof refAugments>(data, augmentId => ({ augmentId })),
  keywords: (data: RepoeData<'keywords'>) =>
    keyed<typeof refKeywords>(data, keywordId => ({ keywordId })),
  tag_details: (data: RepoeData<'tag_details'>) =>
    keyed<typeof refTagDetails>(data, tag => ({ tag })),
} satisfies {
  [D in RepoeDataset]: (
    data: RepoeData<D>,
  ) => RepoeRows<(typeof repoeTables)[D]>
}
