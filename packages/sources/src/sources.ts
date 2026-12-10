import type { z } from 'zod'
import type { SourceAdapter, SourceEndpoints } from './define.ts'
import { SourceRefusedError } from './errors.ts'
import {
  fetchSource,
  fetchSourceRaw,
  parseSourceBody,
  type SourceFetchInit,
  type SourceHttp,
  type SourceRaw,
  type SourceResult,
} from './fetch.ts'

/** `fetchSource` bound to one client: what tools and jobs get as `ctx.sources`. */
export type Sources<N extends string> = {
  fetch<A extends N, E extends SourceEndpoints, K extends keyof E & string>(
    adapter: SourceAdapter<A, E>,
    endpoint: K,
    params: z.input<E[K]['params']>,
    init?: SourceFetchInit,
  ): Promise<SourceResult<z.output<E[K]['response']>>>
  /** The body before parsing, for a caller that stores it first. */
  fetchRaw<A extends N, E extends SourceEndpoints, K extends keyof E & string>(
    adapter: SourceAdapter<A, E>,
    endpoint: K,
    params: z.input<E[K]['params']>,
    init?: SourceFetchInit,
  ): Promise<SourceRaw>
  parse<A extends N, E extends SourceEndpoints, K extends keyof E & string>(
    adapter: SourceAdapter<A, E>,
    endpoint: K,
    raw: SourceRaw,
  ): SourceResult<z.output<E[K]['response']>>
}

export type CreateSourcesOptions = {
  /**
   * True on a hosted process. A `localOnly` source is refused before any
   * request is made.
   */
  hosted?: boolean
}

export function createSources<N extends string>(
  http: SourceHttp<N>,
  { hosted = false }: CreateSourcesOptions = {},
): Sources<N> {
  const refusal = (adapter: SourceAdapter, endpoint: string) =>
    hosted && adapter.localOnly === true
      ? Promise.reject(
          new SourceRefusedError({
            source: adapter.name,
            endpoint,
            url: adapter.origin,
          }),
        )
      : undefined
  return {
    fetch<A extends N, E extends SourceEndpoints, K extends keyof E & string>(
      adapter: SourceAdapter<A, E>,
      endpoint: K,
      params: z.input<E[K]['params']>,
      init?: SourceFetchInit,
    ) {
      return (
        refusal(adapter, endpoint) ??
        fetchSource<A, E, K>(http, adapter, endpoint, params, init)
      )
    },
    fetchRaw<
      A extends N,
      E extends SourceEndpoints,
      K extends keyof E & string,
    >(
      adapter: SourceAdapter<A, E>,
      endpoint: K,
      params: z.input<E[K]['params']>,
      init?: SourceFetchInit,
    ) {
      return (
        refusal(adapter, endpoint) ??
        fetchSourceRaw<A, E, K>(http, adapter, endpoint, params, init)
      )
    },
    parse<A extends N, E extends SourceEndpoints, K extends keyof E & string>(
      adapter: SourceAdapter<A, E>,
      endpoint: K,
      raw: SourceRaw,
    ) {
      return parseSourceBody<A, E, K>(adapter, endpoint, raw)
    },
  }
}
