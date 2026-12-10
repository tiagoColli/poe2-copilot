import {
  deniedHostOf,
  HttpDeniedHostError,
  HttpForbiddenUrlError,
  isForbiddenUrl,
  isSecureUrl,
  readBody,
  scrubUrl,
  type CachedResponse,
  type HttpResponse,
} from '@poe2/core'
import type { z } from 'zod'
import type {
  SourceAdapter,
  SourceEndpoint,
  SourceEndpoints,
} from './define.ts'
import {
  SourceResponseError,
  SourceSchemaError,
  type SourceIssue,
} from './errors.ts'

export type SourceResult<T> = {
  data: T
  /** The response bytes as received. */
  body: Buffer
  fetchedAt: Date
  cache: CachedResponse['cache']
}

/** A 200 response before parsing. `url` has its query values redacted. */
export type SourceRaw = {
  body: Buffer
  contentType?: string
  lastModified?: Date
  fetchedAt: Date
  cache: CachedResponse['cache']
  url: string
}

/** Extra request settings of one source call. */
export type SourceFetchInit = { headers?: Record<string, string> }

export type SourceHttp<N extends string> = {
  getCached: (
    source: N,
    url: string,
    init: { endpoint: string } & SourceFetchInit,
  ) => Promise<CachedResponse>
  request: (
    source: N,
    url: string,
    init: {
      method: 'POST'
      endpoint: string
      headers: Record<string, string>
      body: string
    },
  ) => Promise<HttpResponse>
}

type Fetched = Pick<
  CachedResponse,
  'statusCode' | 'headers' | 'body' | 'fetchedAt' | 'cache'
>

async function post<N extends string>(
  http: SourceHttp<N>,
  source: N,
  endpoint: string,
  url: string,
  payload: unknown,
): Promise<Fetched> {
  const body = JSON.stringify(payload) as string | undefined
  if (body === undefined) {
    throw new Error(`${source} ${endpoint}: body is not JSON`)
  }
  const response = await http.request(source, url, {
    method: 'POST',
    endpoint,
    headers: { 'content-type': 'application/json' },
    body,
  })
  return {
    statusCode: response.statusCode,
    headers: response.headers,
    body: await readBody(response, { source, url }),
    fetchedAt: response.fetchedAt,
    cache: 'bypass',
  }
}

const ERROR_BODY_BYTES = 1024

const NOT_JSON: SourceIssue[] = [
  { path: [], message: 'body is not valid JSON' },
]

function parseJson(body: Buffer): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(body.toString('utf8')) as unknown }
  } catch {
    return { ok: false }
  }
}

function definitionOf(
  adapter: SourceAdapter,
  endpoint: string,
): SourceEndpoint {
  const endpoints: SourceEndpoints = adapter.endpoints
  const definition = Object.hasOwn(endpoints, endpoint)
    ? endpoints[endpoint]
    : undefined
  if (definition === undefined) {
    throw new Error(`${adapter.name}: unknown endpoint ${endpoint}`)
  }
  return definition
}

type Resolved = {
  definition: SourceEndpoint
  parsedParams: unknown
  url: string
}

function resolveRequest(
  adapter: SourceAdapter,
  endpoint: string,
  params: unknown,
): Resolved {
  const definition = definitionOf(adapter, endpoint)
  const parsedParams: unknown = definition.params.parse(params)
  const url = definition.url(parsedParams)
  if (!isSecureUrl(url)) {
    throw new Error(
      `${adapter.name} ${endpoint}: url() must return an absolute https URL`,
    )
  }
  if (isForbiddenUrl(url)) {
    throw new HttpForbiddenUrlError(adapter.name, `${adapter.name} ${endpoint}`)
  }
  const denied = deniedHostOf(url)
  if (denied !== undefined) {
    throw new HttpDeniedHostError(
      adapter.name,
      denied,
      `${adapter.name} ${endpoint}`,
    )
  }
  return { definition, parsedParams, url }
}

function firstHeader(
  headers: CachedResponse['headers'],
  name: string,
): string | undefined {
  const value = headers[name]
  return Array.isArray(value) ? value[0] : value
}

function httpDate(value: string | undefined): Date | undefined {
  if (value === undefined) return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

export type RawResponse = {
  statusCode: number
  body: Buffer
  contentType: string
  fetchedAt: Date
}

/**
 * Sends a GET of `adapter` and returns the response as it came: any status,
 * the body bytes unparsed. The caller decides what a non-200 means.
 */
export async function fetchRaw<
  N extends string,
  E extends SourceEndpoints,
  K extends keyof E & string,
>(
  http: SourceHttp<NoInfer<N>>,
  adapter: SourceAdapter<N, E>,
  endpoint: K,
  params: z.input<E[K]['params']>,
): Promise<RawResponse> {
  const { definition, url } = resolveRequest(adapter, endpoint, params)
  if (definition.method === 'POST') {
    throw new Error(
      `${adapter.name} ${endpoint}: fetchRaw only reads GET endpoints`,
    )
  }
  const response = await http.getCached(adapter.name, url, { endpoint })
  const contentType = firstHeader(response.headers, 'content-type')
  return {
    statusCode: response.statusCode,
    body: response.body,
    contentType:
      contentType === undefined || contentType === ''
        ? 'application/octet-stream'
        : contentType,
    fetchedAt: response.fetchedAt,
  }
}

/** Fetches one endpoint and returns its body unparsed. A status other than 200 throws `SourceResponseError`. */
export async function fetchSourceRaw<
  N extends string,
  E extends SourceEndpoints,
  K extends keyof E & string,
>(
  http: SourceHttp<NoInfer<N>>,
  adapter: SourceAdapter<N, E>,
  endpoint: K,
  params: z.input<E[K]['params']>,
  init: SourceFetchInit = {},
): Promise<SourceRaw> {
  const { definition, parsedParams, url } = resolveRequest(
    adapter,
    endpoint,
    params,
  )
  const response: Fetched =
    definition.method === 'POST'
      ? await post(
          http,
          adapter.name,
          endpoint,
          url,
          definition.body(parsedParams),
        )
      : await http.getCached(adapter.name, url, {
          endpoint,
          ...(init.headers && { headers: init.headers }),
        })

  const scrubbed = scrubUrl(url)
  if (response.statusCode !== 200) {
    throw new SourceResponseError({
      source: adapter.name,
      endpoint,
      url: scrubbed,
      status: response.statusCode,
      body: response.body.subarray(0, ERROR_BODY_BYTES).toString('utf8'),
    })
  }
  const contentType = firstHeader(response.headers, 'content-type')
  const lastModified = httpDate(firstHeader(response.headers, 'last-modified'))
  return {
    body: response.body,
    ...(contentType === undefined ? {} : { contentType }),
    ...(lastModified === undefined ? {} : { lastModified }),
    fetchedAt: response.fetchedAt,
    cache: response.cache,
    url: scrubbed,
  }
}

/** Parses a body from `fetchSourceRaw` with the endpoint's schema. Drift throws `SourceSchemaError`. */
export function parseSourceBody<
  N extends string,
  E extends SourceEndpoints,
  K extends keyof E & string,
>(
  adapter: SourceAdapter<N, E>,
  endpoint: K,
  raw: SourceRaw,
): SourceResult<z.output<E[K]['response']>> {
  const definition = definitionOf(adapter, endpoint)
  const { fetchedAt, cache } = raw
  const fields = { source: adapter.name, endpoint, url: raw.url }
  let value: unknown
  if (definition.parse === 'text') {
    value = raw.body.toString('utf8')
  } else {
    const json = parseJson(raw.body)
    if (!json.ok) {
      throw new SourceSchemaError({
        ...fields,
        fetchedAt,
        cache,
        issues: NOT_JSON,
      })
    }
    value = json.value
  }
  const parsed = definition.response.safeParse(value)
  if (!parsed.success) {
    throw new SourceSchemaError({
      ...fields,
      fetchedAt,
      cache,
      issues: parsed.error.issues,
    })
  }
  return {
    data: parsed.data as z.output<E[K]['response']>,
    body: raw.body,
    fetchedAt,
    cache,
  }
}

export async function fetchSource<
  N extends string,
  E extends SourceEndpoints,
  K extends keyof E & string,
>(
  http: SourceHttp<NoInfer<N>>,
  adapter: SourceAdapter<N, E>,
  endpoint: K,
  params: z.input<E[K]['params']>,
  init?: SourceFetchInit,
): Promise<SourceResult<z.output<E[K]['response']>>> {
  const raw = await fetchSourceRaw<N, E, K>(
    http,
    adapter,
    endpoint,
    params,
    init,
  )
  return parseSourceBody<N, E, K>(adapter, endpoint, raw)
}
