import { z } from 'zod'
import { formatIssuePath } from './errors.ts'
import { recordEntry, type RecordEntry } from './fixtures.ts'
import { repoe, repoeDatasets, type RepoeDataset } from './repoe.ts'

/** What the RePoE fixtures keep: these records and what they reference. */
export const repoeSeeds = {
  bases: [
    'Metadata/Items/Armours/BodyArmours/FourBodyStr1',
    'Metadata/Items/Rings/FourRing1',
  ],
  maceTagSet: 'ezomyte_basetype,mace,one_hand_weapon,onehand,weapon,default',
  mods: [
    'IncreasedLife13',
    'FireDamagePrefixOnWeapon8_',
    'AddedFireDamage1',
    'LifeRegeneration1',
    'LifeLeech1',
    'ReducedLocalAttributeRequirements1',
  ],
  repeatedTranslation: 'all_damage_can_ignite',
  uniques: ['Grip of Kulemak', 'Astramentis', 'Andvarius'],
  ascendancies: 1,
  augments: 2,
  keywords: 3,
}

type TrimState = {
  baseIds: string[]
  itemClassIds: Set<string>
  baseTags: Set<string>
  tagSets: { baseId: string; itemClassId: string; tagSet: string }[]
  classNames: Map<string, string>
  modIds: Set<string>
  statIds: Set<string>
  handlerNames: Set<string>
  flavourIds: Set<string>
}

type Json = Record<string, unknown>

function readJson(dataset: string, body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8')) as unknown
  } catch {
    throw new Error(`repoe ${dataset}: the body is not valid JSON`)
  }
}

const SHOWN_ISSUES = 3

function parseAs<T extends z.ZodType>(
  dataset: string,
  schema: T,
  raw: unknown,
): z.output<T> {
  const result = schema.safeParse(raw)
  if (result.success) return result.data
  const { issues } = result.error
  const shown = issues
    .slice(0, SHOWN_ISSUES)
    .map(issue => `${formatIssuePath(issue.path)}: ${issue.message}`)
  const more = issues.length - shown.length
  if (more > 0) shown.push(`${String(more)} more`)
  throw new Error(
    `repoe ${dataset}: the export no longer matches its schema (${shown.join('; ')})`,
  )
}

function missing(dataset: string, seed: string): Error {
  return new Error(`repoe ${dataset}: seed ${seed} is missing`)
}

function pick(source: Json, keys: Iterable<string>): Json {
  const kept: Json = {}
  for (const key of keys) {
    if (Object.hasOwn(source, key)) kept[key] = source[key]
  }
  return kept
}

function encode(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value))
}

const recordsOf = <T extends z.ZodType>(value: T) => z.record(z.string(), value)

const gems = recordsOf(z.looseObject({ gem_type: z.string() }))
const templates = recordsOf(
  z.looseObject({
    tokens: z.array(z.looseObject({ stat: z.string().optional() })).optional(),
  }),
)

function firstKeys(dataset: string, raw: Json, count: number): string[] {
  const keys = Object.keys(raw).slice(0, count)
  if (keys.length < count) {
    throw missing(dataset, `${String(count)} records`)
  }
  return keys
}

type Trim = (raw: unknown, state: TrimState) => unknown

const trims: Record<RepoeDataset, Trim> = {
  base_items(raw, state) {
    const bases = parseAs(
      'base_items',
      repoe.endpoints.base_items.response,
      raw,
    )
    const mace = Object.keys(bases).find(
      id => bases[id]?.tags.join(',') === repoeSeeds.maceTagSet,
    )
    if (mace === undefined) throw missing('base_items', repoeSeeds.maceTagSet)
    for (const baseId of [...repoeSeeds.bases, mace]) {
      const base = bases[baseId]
      if (base === undefined) throw missing('base_items', baseId)
      state.baseIds.push(baseId)
      state.itemClassIds.add(base.item_class)
      for (const tag of base.tags) state.baseTags.add(tag)
      state.tagSets.push({
        baseId,
        itemClassId: base.item_class,
        tagSet: base.tags.join(','),
      })
      const implicits = z
        .array(z.string())
        .catch([])
        .parse((base as Json)['implicits'])
      for (const modId of implicits) state.modIds.add(modId)
    }
    return pick(raw as Json, state.baseIds)
  },

  item_classes(raw, state) {
    const classes = parseAs(
      'item_classes',
      repoe.endpoints.item_classes.response,
      raw,
    )
    for (const id of state.itemClassIds) {
      const itemClass = classes[id]
      if (itemClass === undefined) throw missing('item_classes', id)
      state.classNames.set(id, itemClass.name)
    }
    return pick(raw as Json, state.itemClassIds)
  },

  mods_by_base(raw, state) {
    const all = parseAs(
      'mods_by_base',
      repoe.endpoints.mods_by_base.response,
      raw,
    )
    const kept: Record<string, Json> = {}
    for (const { baseId, itemClassId, tagSet } of state.tagSets) {
      const className = state.classNames.get(itemClassId) ?? itemClassId
      const set = all[className]?.[tagSet]
      if (set === undefined) {
        throw missing('mods_by_base', `${className} ${tagSet} (${baseId})`)
      }
      const rawClass = (raw as Record<string, Json>)[className] ?? {}
      kept[className] = { ...kept[className], [tagSet]: rawClass[tagSet] }
      for (const groups of Object.values(set.mods)) {
        for (const mods of Object.values(groups)) {
          for (const modId of Object.keys(mods)) state.modIds.add(modId)
        }
      }
    }
    return kept
  },

  mods(raw, state) {
    const mods = parseAs('mods', repoe.endpoints.mods.response, raw)
    for (const modId of repoeSeeds.mods) {
      if (mods[modId] === undefined) throw missing('mods', modId)
      state.modIds.add(modId)
    }
    const keptIds = [...state.modIds].filter(id => mods[id] !== undefined)
    for (const id of keptIds) {
      for (const stat of mods[id]?.stats ?? []) state.statIds.add(stat.id)
    }
    return pick(raw as Json, keptIds)
  },

  stat_translations(raw, state) {
    const entries = parseAs(
      'stat_translations',
      repoe.endpoints.stat_translations.response,
      raw,
    )
    const repeated = entries.filter(
      entry => entry.ids.join(',') === repoeSeeds.repeatedTranslation,
    )
    if (repeated.length < 2) {
      throw missing(
        'stat_translations',
        `${repoeSeeds.repeatedTranslation} (repeated)`,
      )
    }
    const kept = (raw as unknown[]).filter((_entry, index) => {
      const entry = entries[index]
      if (entry === undefined) return false
      return (
        entry.ids.join(',') === repoeSeeds.repeatedTranslation ||
        entry.ids.some(id => state.statIds.has(id))
      )
    })
    for (const entry of parseAs(
      'stat_translations',
      repoe.endpoints.stat_translations.response,
      kept,
    )) {
      for (const variant of entry.English) {
        for (const names of variant.index_handlers) {
          for (const name of names) state.handlerNames.add(name)
        }
      }
    }
    return kept
  },

  stat_value_handlers(raw, state) {
    return pick(raw as Json, state.handlerNames)
  },

  stats_by_file(raw, state) {
    const all = parseAs('stats_by_file', templates, raw)
    const kept = Object.keys(all).filter(template =>
      (all[template]?.tokens ?? []).some(
        token => token.stat !== undefined && state.statIds.has(token.stat),
      ),
    )
    return pick(raw as Json, kept)
  },

  uniques(raw, state) {
    const uniques = parseAs('uniques', repoe.endpoints.uniques.response, raw)
    const kept: string[] = []
    for (const name of repoeSeeds.uniques) {
      const keys = Object.keys(uniques).filter(
        key => uniques[key]?.name === name,
      )
      if (keys.length === 0) throw missing('uniques', name)
      for (const key of keys) {
        kept.push(key)
        const visualId = uniques[key]?.visual_identity.id
        if (visualId !== undefined) state.flavourIds.add(visualId)
      }
    }
    return pick(raw as Json, kept)
  },

  flavour(raw, state) {
    const kept = pick(raw as Json, state.flavourIds)
    if (Object.keys(kept).length === 0) {
      throw missing('flavour', 'a flavour text of a kept unique')
    }
    return kept
  },

  skill_gems(raw) {
    const all = parseAs('skill_gems', gems, raw)
    const active = Object.keys(all).find(id => all[id]?.gem_type === 'active')
    const support = Object.keys(all).find(id => all[id]?.gem_type === 'support')
    if (active === undefined) throw missing('skill_gems', 'an active gem')
    if (support === undefined) throw missing('skill_gems', 'a support gem')
    return pick(raw as Json, [active, support])
  },

  ascendancies(raw) {
    return pick(
      raw as Json,
      firstKeys('ascendancies', raw as Json, repoeSeeds.ascendancies),
    )
  },

  augments(raw) {
    return pick(
      raw as Json,
      firstKeys('augments', raw as Json, repoeSeeds.augments),
    )
  },

  keywords(raw) {
    return pick(
      raw as Json,
      firstKeys('keywords', raw as Json, repoeSeeds.keywords),
    )
  },

  tag_details(raw, state) {
    return pick(raw as Json, state.baseTags)
  },
}

/** The order trims run in: each reads what the ones before it kept. */
export const repoeTrimOrder: readonly RepoeDataset[] = [
  'base_items',
  'item_classes',
  'mods_by_base',
  'mods',
  'stat_translations',
  'stat_value_handlers',
  'stats_by_file',
  'uniques',
  'flavour',
  'skill_gems',
  'ascendancies',
  'augments',
  'keywords',
  'tag_details',
]

/** One trim function per dataset, sharing what earlier trims kept. */
export function repoeTrims(): Record<RepoeDataset, (body: Buffer) => Buffer> {
  const state: TrimState = {
    baseIds: [],
    itemClassIds: new Set(),
    baseTags: new Set(),
    tagSets: [],
    classNames: new Map(),
    modIds: new Set(),
    statIds: new Set(),
    handlerNames: new Set(),
    flavourIds: new Set(),
  }
  return Object.fromEntries(
    repoeDatasets.map(dataset => [
      dataset,
      (body: Buffer) => encode(trims[dataset](readJson(dataset, body), state)),
    ]),
  ) as Record<RepoeDataset, (body: Buffer) => Buffer>
}

/** The RePoE record list: the index page, then every dataset, trimmed. */
export function repoeRecordEntries(): RecordEntry[] {
  const trim = repoeTrims()
  return [
    recordEntry(repoe, 'index', {}, 'repoe/index.json'),
    ...repoeTrimOrder.map(dataset => ({
      ...recordEntry(repoe, dataset, {}, `repoe/${dataset}.json`),
      trim: trim[dataset],
    })),
  ]
}
