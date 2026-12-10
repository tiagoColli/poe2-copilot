import { defineTool, withOrigins, type Tool } from '@poe2/tools'
import { z } from 'zod'

/** Plausible neighbours of the real tools, so the model has real choices to make at 10 and 30 tools. */
const NAMES = [
  'item_base_lookup',
  'passive_node_lookup',
  'skill_gem_lookup',
  'support_gem_lookup',
  'unique_item_lookup',
  'currency_rates',
  'trade_listing_search',
  'build_import',
  'build_export',
  'boss_guide_lookup',
  'map_modifier_lookup',
  'ascendancy_lookup',
  'atlas_tree_lookup',
  'crafting_cost_estimate',
  'drop_table_lookup',
  'vendor_recipe_lookup',
  'league_mechanic_lookup',
  'patch_note_diff',
  'character_stats_lookup',
  'resistance_calculator',
  'damage_calculator',
  'flask_lookup',
  'rune_lookup',
  'waystone_lookup',
  'npc_dialogue_lookup',
  'quest_walkthrough',
  'loot_filter_builder',
  'ladder_search',
  'stash_valuation',
  'divination_card_lookup',
  'tier_list_lookup',
  'streamer_build_search',
]

export const DECOY_ANSWER = 'not available in this run'

const decoyOutput = z.object(withOrigins({ message: z.string() }))

function decoy(name: string): Tool {
  return defineTool({
    name,
    description: `Looks up ${name.replaceAll('_', ' ')} for Path of Exile 2.`,
    input: z.object({ query: z.string().describe('What to look up.') }),
    output: decoyOutput,
    offeredIn: ['chat'],
    handler: () => ({ message: DECOY_ANSWER, origins: [] }),
  })
}

/**
 * The real tools plus decoys, `size` in all: real tools first in the given
 * order, then decoys in list order. Throws when the real list is longer.
 */
export function withDecoys(real: readonly Tool[], size: number): Tool[] {
  if (real.length > size) {
    throw new Error(
      `${String(real.length)} real tools do not fit in a list of ${String(size)}`,
    )
  }
  const taken = new Set(real.map(tool => tool.name))
  const extra = NAMES.filter(name => !taken.has(name)).slice(
    0,
    size - real.length,
  )
  if (real.length + extra.length < size) {
    throw new Error(`not enough decoys for a list of ${String(size)}`)
  }
  return [...real, ...extra.map(decoy)]
}
