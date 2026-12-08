import type { SourceAdapter, SourceEndpoints, SourceName } from '@poe2/sources'
import type { z } from 'zod'
import type { ToolContext } from './define.ts'

export type SourceStamp = {
  name: string
  endpoint: string
  fetchedAt: string
}

/** Fetches through `ctx.sources` and stamps which source answered and when it was fetched. */
export async function fetchSourced<
  A extends SourceName,
  E extends SourceEndpoints,
  K extends keyof E & string,
>(
  ctx: Pick<ToolContext, 'sources'>,
  adapter: SourceAdapter<A, E>,
  endpoint: K,
  params: z.input<E[K]['params']>,
): Promise<{ data: z.output<E[K]['response']>; source: SourceStamp }> {
  const { data, fetchedAt } = await ctx.sources.fetch(adapter, endpoint, params)
  return {
    data,
    source: {
      name: adapter.name,
      endpoint,
      fetchedAt: fetchedAt.toISOString(),
    },
  }
}
