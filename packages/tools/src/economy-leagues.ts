import { poeNinja } from '@poe2/sources'
import { z } from 'zod'
import { defineTool } from './define.ts'
import { fetchSourced, type SourceStamp } from './sourced.ts'

export type EconomyLeaguesOutput = {
  leagues: { id: string; name: string }[]
  sources: SourceStamp[]
}

export const economyLeagues = defineTool({
  name: 'economy_leagues',
  description:
    "The PoE2 leagues poe.ninja has economy data for (id and name), with when poe.ninja's data was fetched. For the current league and its league day, use league_state.",
  input: z.object({}),
  handler: async (_args, ctx): Promise<EconomyLeaguesOutput> => {
    const { data, source } = await fetchSourced(ctx, poeNinja, 'leagues', {})
    return {
      leagues: data.map(({ id, name }) => ({ id, name })),
      sources: [source],
    }
  },
})
