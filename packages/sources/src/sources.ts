import type { z } from 'zod'
import type { SourceAdapter, SourceEndpoints } from './define.ts'
import { fetchSource, type SourceHttp, type SourceResult } from './fetch.ts'

/** `fetchSource` bound to one client: what tools and jobs get as `ctx.sources`. */
export type Sources<N extends string> = {
  fetch<A extends N, E extends SourceEndpoints, K extends keyof E & string>(
    adapter: SourceAdapter<A, E>,
    endpoint: K,
    params: z.input<E[K]['params']>,
  ): Promise<SourceResult<z.output<E[K]['response']>>>
}

export function createSources<N extends string>(
  http: SourceHttp<N>,
): Sources<N> {
  return {
    fetch<A extends N, E extends SourceEndpoints, K extends keyof E & string>(
      adapter: SourceAdapter<A, E>,
      endpoint: K,
      params: z.input<E[K]['params']>,
    ) {
      return fetchSource<A, E, K>(http, adapter, endpoint, params)
    },
  }
}
