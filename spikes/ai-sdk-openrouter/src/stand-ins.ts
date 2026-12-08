import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'

const ITEM_FIXTURE = new URL(
  '../../../packages/core/src/item-text/fixtures/0.1/rare-body-armour.plain.txt',
  import.meta.url,
)

/** The fixture's item text without its `## source` header line. */
export const pastedItemText = readFileSync(ITEM_FIXTURE, 'utf8')
  .replace(/^## .*\n/, '')
  .trimEnd()

const STAT_FILTERS = [
  'maximum_life',
  'maximum_mana',
  'maximum_energy_shield',
  'increased_energy_shield',
  'increased_armour',
  'increased_evasion',
  'fire_resistance',
  'cold_resistance',
  'lightning_resistance',
  'chaos_resistance',
  'all_elemental_resistances',
  'strength',
  'dexterity',
  'intelligence',
  'all_attributes',
  'stun_threshold',
  'life_regeneration',
  'mana_regeneration',
  'spirit',
  'movement_speed',
  'attack_speed',
  'cast_speed',
  'critical_hit_chance',
  'critical_damage_bonus',
  'spell_damage',
  'physical_damage',
  'elemental_damage',
  'fire_damage',
  'cold_damage',
  'lightning_damage',
  'chaos_damage',
  'projectile_skill_level',
  'spell_skill_level',
  'melee_skill_level',
  'minion_skill_level',
  'item_rarity',
  'light_radius',
  'thorns_damage',
  'block_chance',
  'evasion_rating',
  'armour',
  'energy_shield_recharge',
  'life_leech',
  'mana_leech',
  'flask_charges',
] as const

const statFilter = (stat: string) =>
  z
    .object({
      min: z.number().optional().describe('Lowest value the listing may roll.'),
      max: z
        .number()
        .optional()
        .describe('Highest value the listing may roll.'),
      weight: z
        .number()
        .min(0)
        .max(10)
        .optional()
        .describe('How much this stat counts in a weighted sum search.'),
    })
    .optional()
    .describe(
      `Filter on the ${stat.replaceAll('_', ' ')} modifier. Leave it out to keep the value from the pasted item; set min and max to widen or narrow the comparison with listed items on the trade site.`,
    )

export const priceCheckInput = z.object({
  item: z
    .string()
    .min(1)
    .describe(
      'The full item text exactly as the user pasted it (Ctrl+C in game), every line and separator unchanged.',
    ),
  league: z
    .string()
    .optional()
    .describe('Trade league; leave it out for the current league.'),
  currency: z
    .enum(['exalted', 'divine', 'chaos'])
    .optional()
    .describe('Currency to report the price in.'),
  online: z
    .enum(['online', 'any'])
    .optional()
    .describe('Only listings of sellers online now, or any listing.'),
  filters: z
    .object(
      Object.fromEntries(STAT_FILTERS.map(stat => [stat, statFilter(stat)])),
    )
    .optional()
    .describe('Per-modifier search filters.'),
})

const buildCompareInput = z.object({
  build: z.object({
    class: z.enum([
      'warrior',
      'ranger',
      'witch',
      'sorceress',
      'mercenary',
      'monk',
      'huntress',
      'druid',
    ]),
    ascendancy: z.string(),
    skills: z.array(
      z.object({
        name: z.string(),
        slot: z.enum(['main', 'aura', 'movement', 'utility']),
        supports: z.array(z.string()).max(5),
      }),
    ),
  }),
  compare: z.object({
    metric: z.enum(['dps', 'effective_hp', 'clear_speed']),
    against: z.object({
      kind: z.enum(['ladder', 'guide', 'previous']),
      id: z.string(),
    }),
  }),
})

export type DummyRun = { name: string; startedAt: number; endedAt: number }

export type StandInOptions = {
  /** How long each dummy lookup takes. */
  dummyDelayMs?: number
  /** Called after each dummy lookup with its start and end times. */
  onDummyRun?: (run: DummyRun) => void
}

const DUMMY_COUNT = 19

function dummy(index: number, options: StandInOptions) {
  const name = `dummy_lookup_${String(index).padStart(2, '0')}`
  return [
    name,
    tool({
      description: `Looks up reference value number ${String(index)} for a query. Use it only when the user asks for dummy lookup ${String(index)}.`,
      inputSchema: z.object({ query: z.string() }),
      execute: async ({ query }, { abortSignal }) => {
        const startedAt = Date.now()
        await sleep(options.dummyDelayMs ?? 0, undefined, {
          signal: abortSignal,
        })
        const endedAt = Date.now()
        options.onDummyRun?.({ name, startedAt, endedAt })
        return { name, query, value: index * 10 }
      },
    }),
  ] as const
}

/** The 21 spike-only tools: price_check, build_compare and 19 dummies. */
export function standIns(options: StandInOptions = {}): ToolSet {
  return {
    price_check: tool({
      description:
        'Estimates the price of an item the user pasted. Pass the whole pasted text in `item`.',
      inputSchema: priceCheckInput,
      execute: () => ({
        estimate: { min: 3, max: 5, currency: 'divine' },
        basis: 'canned stand-in result',
      }),
    }),
    build_compare: tool({
      description:
        'Compares a build with a ladder character, a guide or an earlier version of the build.',
      inputSchema: buildCompareInput,
      execute: () => ({ delta: 0.12, metric: 'dps' }),
    }),
    ...Object.fromEntries(
      Array.from({ length: DUMMY_COUNT }, (_, i) => dummy(i + 1, options)),
    ),
  }
}
