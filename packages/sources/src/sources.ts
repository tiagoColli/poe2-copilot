import type { z } from 'zod'
import type { SourceAdapter, SourceEndpoints } from './define.ts'
import { SourceRefusedError } from './errors.ts'
import { fetchSource, type SourceHttp, type SourceResult } from './fetch.ts'

/** `fetchSource` bound to one client: what tools and jobs get as `ctx.sources`. */
export type Sources<N extends string> = {
  fetch<A extends N, E extends SourceEndpoints, K extends keyof E & string>(
    adapter: SourceAdapter<A, E>,
    endpoint: K,
    params: z.input<E[K]['params']>,
  ): Promise<SourceResult<z.output<E[K]['response']>>>
}

export type CreateSourcesOptions = {
  /**
   * True on a hosted process (E0-13). A `localOnly` source is refused before
   * any request is made (D8).
   */
  hosted?: boolean
}

export function createSources<N extends string>(
  http: SourceHttp<N>,
  { hosted = false }: CreateSourcesOptions = {},
): Sources<N> {
  return {
    fetch<A extends N, E extends SourceEndpoints, K extends keyof E & string>(
      adapter: SourceAdapter<A, E>,
      endpoint: K,
      params: z.input<E[K]['params']>,
    ) {
      if (hosted && adapter.localOnly === true) {
        return Promise.reject(
          new SourceRefusedError({
            source: adapter.name,
            endpoint,
            url: adapter.origin,
          }),
        )
      }
      return fetchSource<A, E, K>(http, adapter, endpoint, params)
    },
  }
}
