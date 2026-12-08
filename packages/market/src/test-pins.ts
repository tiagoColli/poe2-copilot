import { join } from 'node:path'
import {
  createSources,
  fetchExchangeHour,
  ggg,
  poe2scout,
  poeNinja,
  type ExchangeOverview,
  type GggExchangeResult,
  type Poe2scoutItem,
  type Poe2scoutLeague,
  type UniqueOverview,
} from '@poe2/sources'
import { replayClient } from '@poe2/sources/testing'
import { PIN_HOUR, PIN_HOUR_FILE, PIN_LEAGUE } from './pins/keep.ts'
import type { Fetched } from './types.ts'

const fixtures = join(import.meta.dirname, '..', 'fixtures')

/** After the pinned hour is complete and published. */
export const PIN_NOW = (PIN_HOUR + 7200) * 1000

export type Pins = {
  ninjaLeagues: Fetched<readonly { id: string; name: string }[]>
  ninjaCurrency: Fetched<ExchangeOverview>
  ninjaFragments: Fetched<ExchangeOverview>
  ninjaUniqueWeapons: Fetched<UniqueOverview>
  scoutLeagues: Fetched<readonly Poe2scoutLeague[]>
  scoutItems: Fetched<readonly Poe2scoutItem[]>
  gggHour: GggExchangeResult
}

const PIN_FILES = [
  'poe-ninja/leagues.json',
  'poe-ninja/exchange-currency.json',
  'poe-ninja/exchange-fragments.json',
  'poe-ninja/unique-weapons.json',
  'poe2scout/leagues.json',
  'poe2scout/items.json',
  PIN_HOUR_FILE,
].map(file => join(fixtures, file))

/** Every pinned recording, parsed through its adapter, with a fixed clock. */
export async function loadPins(): Promise<Pins> {
  let now = PIN_NOW
  const clock = {
    now: () => now,
    sleep: (ms: number) => {
      now += ms
      return Promise.resolve()
    },
  }
  const { http, close } = await replayClient(PIN_FILES, {
    adapters: [poeNinja, poe2scout, ggg],
    clock,
  })
  try {
    const sources = createSources(http)
    return {
      ninjaLeagues: await sources.fetch(poeNinja, 'leagues', {}),
      ninjaCurrency: await sources.fetch(poeNinja, 'exchange-overview', {
        league: PIN_LEAGUE,
        type: 'Currency',
      }),
      ninjaFragments: await sources.fetch(poeNinja, 'exchange-overview', {
        league: PIN_LEAGUE,
        type: 'Fragments',
      }),
      ninjaUniqueWeapons: await sources.fetch(poeNinja, 'unique-overview', {
        league: PIN_LEAGUE,
        type: 'UniqueWeapons',
      }),
      scoutLeagues: await sources.fetch(poe2scout, 'leagues', {}),
      scoutItems: await sources.fetch(poe2scout, 'items', {
        league: PIN_LEAGUE,
      }),
      gggHour: await fetchExchangeHour(
        sources,
        { hour: PIN_HOUR, leagues: [PIN_LEAGUE] },
        { now: clock.now },
      ),
    }
  } finally {
    await close()
  }
}
