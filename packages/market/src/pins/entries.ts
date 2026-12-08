import { ggg, poe2scout, poeNinja } from '@poe2/sources'
import { recordEntry, type RecordEntry } from '@poe2/sources/testing'
import { PIN_HOUR, PIN_HOUR_FILE, PIN_LEAGUE } from './keep.ts'
import {
  trimFragments,
  trimHour,
  trimScoutItems,
  trimUniques,
} from './trims.ts'

/**
 * The recordings the market tests replay. `poe-ninja/leagues.json` is not
 * here: poe.ninja dropped Forbidden Rites from its league list after the
 * recording, and the kept copy is the only one that lists it.
 */
export const pinEntries: readonly RecordEntry[] = [
  recordEntry(
    poeNinja,
    'exchange-overview',
    { league: PIN_LEAGUE, type: 'Currency' },
    'poe-ninja/exchange-currency.json',
  ),
  recordEntry(
    poeNinja,
    'exchange-overview',
    { league: PIN_LEAGUE, type: 'Fragments' },
    'poe-ninja/exchange-fragments.json',
    { trim: trimFragments },
  ),
  recordEntry(
    poeNinja,
    'unique-overview',
    { league: PIN_LEAGUE, type: 'UniqueWeapons' },
    'poe-ninja/unique-weapons.json',
    { trim: trimUniques },
  ),
  recordEntry(poe2scout, 'leagues', {}, 'poe2scout/leagues.json'),
  recordEntry(
    poe2scout,
    'items',
    { league: PIN_LEAGUE },
    'poe2scout/items.json',
    { trim: trimScoutItems },
  ),
  recordEntry(ggg, 'currency-exchange', { hour: PIN_HOUR }, PIN_HOUR_FILE, {
    trim: trimHour,
  }),
]
