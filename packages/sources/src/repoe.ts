import { z } from 'zod'
import { defineEndpoint, defineSource } from './define.ts'

const SITE = 'https://repoe-fork.github.io/poe2/'

function records<T extends z.ZodType>(value: T) {
  return z
    .record(z.string(), value)
    .refine(found => Object.keys(found).length > 0, { error: 'no records' })
}

const anyRecord = records(z.looseObject({}))

const stat = z.looseObject({ id: z.string(), min: z.number(), max: z.number() })

const condition = z.looseObject({
  min: z.number().optional(),
  max: z.number().optional(),
  negated: z.boolean().optional(),
})

const variant = z.looseObject({
  condition: z.array(condition),
  format: z.array(z.string()),
  index_handlers: z.array(z.array(z.string())),
  string: z.string(),
})

const schemas = {
  item_classes: records(z.looseObject({ name: z.string() })),
  base_items: records(
    z.looseObject({ item_class: z.string(), tags: z.array(z.string()) }),
  ),
  mods: records(
    z.looseObject({
      domain: z.string(),
      generation_type: z.string(),
      type: z.string(),
      required_level: z.int(),
      stats: z.array(stat),
      text: z.string().optional(),
    }),
  ),
  mods_by_base: records(
    z.record(
      z.string(),
      z.looseObject({
        bases: z.array(z.string()),
        mods: z.record(
          z.string(),
          z.record(z.string(), z.record(z.string(), z.int())),
        ),
      }),
    ),
  ),
  stat_value_handlers: records(
    z.looseObject({
      type: z.string(),
      multiplier: z.number().optional(),
      divisor: z.number().optional(),
      addend: z.number().optional(),
      precision: z.int().optional(),
      fixed: z.boolean().optional(),
    }),
  ),
  stat_translations: z
    .array(
      z.looseObject({
        ids: z.array(z.string()).min(1),
        English: z.array(variant).min(1),
      }),
    )
    .min(1, { error: 'no records' }),
  stats_by_file: anyRecord,
  uniques: records(
    z.looseObject({
      name: z.string(),
      visual_identity: z.looseObject({ id: z.string() }),
    }),
  ),
  flavour: records(z.string()),
  skill_gems: anyRecord,
  ascendancies: anyRecord,
  augments: anyRecord,
  keywords: anyRecord,
  tag_details: anyRecord,
}

export type RepoeDataset = keyof typeof schemas

/** The datasets in the order an import reads them. */
export const repoeDatasets = Object.keys(schemas) as RepoeDataset[]

function datasetUrl(dataset: RepoeDataset): string {
  return dataset === 'stat_translations'
    ? `${SITE}stat_translations/stat_descriptions.min.json`
    : `${SITE}${dataset}.min.json`
}

function dataset<R extends z.ZodType>(name: RepoeDataset, response: R) {
  return defineEndpoint({
    params: z.object({}),
    url: () => datasetUrl(name),
    response,
  })
}

/**
 * The RePoE export of PoE2 game data. Every file is read fresh: a cached file
 * next to fresh ones would mix two exports.
 */
export const repoe = defineSource({
  name: 'repoe',
  origin: 'https://repoe-fork.github.io',
  rateLimit: { rules: [{ hits: 2, periodS: 1, restrictS: 0 }] },
  cacheTtlMs: 0,
  endpoints: {
    index: defineEndpoint({
      params: z.object({}),
      url: () => SITE,
      parse: 'text',
      response: z.string().min(1),
    }),
    item_classes: dataset('item_classes', schemas.item_classes),
    base_items: dataset('base_items', schemas.base_items),
    mods: dataset('mods', schemas.mods),
    mods_by_base: dataset('mods_by_base', schemas.mods_by_base),
    stat_value_handlers: dataset(
      'stat_value_handlers',
      schemas.stat_value_handlers,
    ),
    stat_translations: dataset('stat_translations', schemas.stat_translations),
    stats_by_file: dataset('stats_by_file', schemas.stats_by_file),
    uniques: dataset('uniques', schemas.uniques),
    flavour: dataset('flavour', schemas.flavour),
    skill_gems: dataset('skill_gems', schemas.skill_gems),
    ascendancies: dataset('ascendancies', schemas.ascendancies),
    augments: dataset('augments', schemas.augments),
    keywords: dataset('keywords', schemas.keywords),
    tag_details: dataset('tag_details', schemas.tag_details),
  },
})
