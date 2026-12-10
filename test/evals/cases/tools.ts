import type { Case } from '../case.ts'

export const toolCases: Case[] = [
  {
    id: 'tool:league-state',
    message: 'what day of the league is it?',
    expectTools: [['league_state']],
  },
  {
    id: 'tool:economy-leagues',
    message: 'which leagues does poe.ninja list?',
    expectTools: [['economy_leagues']],
  },
]
