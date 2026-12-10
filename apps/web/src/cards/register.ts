import { kbSearchOutput, leagueStateOutput } from '@poe2/shapes'
import { KbSearchCard } from './kb-search-card'
import { LeagueStateCard } from './league-state-card'
import { registerCard } from './registry'

registerCard('league_state', {
  parse: value => leagueStateOutput.safeParse(value),
  Card: LeagueStateCard,
})
registerCard('kb_search', {
  parse: value => kbSearchOutput.safeParse(value),
  Card: KbSearchCard,
})
