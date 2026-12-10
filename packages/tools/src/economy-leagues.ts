import { economyLeaguesOutput, type Origin } from '@poe2/shapes'
import { poeNinja } from '@poe2/sources'
import { z } from 'zod'
import { defineTool } from './define.ts'
import { fetchSourced, originFromStamp, type SourceStamp } from './sourced.ts'

export type EconomyLeaguesOutput = {
  leagues: { id: string; name: string }[]
  sources: SourceStamp[]
  origins: Origin[]
}

export const economyLeagues = defineTool({
  name: 'economy_leagues',
  description:
    "The PoE2 leagues poe.ninja has economy data for (id and name), with when poe.ninja's data was fetched. For the current league and its league day, use league_state.",
  input: z.object({}),
  // poe.ninja is fetched over the network and a call may wait for a rate-limit slot.
  timeout: 'long',
  output: economyLeaguesOutput,
  handler: async (_args, ctx): Promise<EconomyLeaguesOutput> => {
    const { data, source } = await fetchSourced(ctx, poeNinja, 'leagues', {})
    return {
      leagues: data.map(({ id, name }) => ({ id, name })),
      sources: [source],
      origins: [originFromStamp(source)],
    }
  },
})
