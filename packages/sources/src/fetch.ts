import {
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

export type SourceHttp<N extends string> = {
  getCached: (
    source: N,
    url: string,
    init: { endpoint: string },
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
  'statusCode' | 'body' | 'fetchedAt' | 'cache'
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
    body: await readBody(response, { source, url }),
    fetchedAt: response.fetchedAt,
    cache: 'bypass',
  }
}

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
  const endpoints: SourceEndpoints = adapter.endpoints
  const definition = Object.hasOwn(endpoints, endpoint)
    ? endpoints[endpoint]
    : undefined
  if (definition === undefined) {
    throw new Error(`${adapter.name}: unknown endpoint ${endpoint}`)
  }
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
  return { definition, parsedParams, url }
}

export type RawResponse = {
  statusCode: number
  body: Buffer
  contentType: string
  fetchedAt: Date
  url: string
}

function headerValue(value: string | string[] | undefined): string {
  const first = Array.isArray(value) ? value[0] : value
  return first === undefined || first === ''
    ? 'application/octet-stream'
    : first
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
  return {
    statusCode: response.statusCode,
    body: response.body,
    contentType: headerValue(response.headers['content-type']),
    fetchedAt: response.fetchedAt,
    url: scrubUrl(url),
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
): Promise<SourceResult<z.output<E[K]['response']>>> {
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
      : await http.getCached(adapter.name, url, { endpoint })

  const fields = { source: adapter.name, endpoint, url: scrubUrl(url) }
  if (response.statusCode !== 200) {
    throw new SourceResponseError({ ...fields, status: response.statusCode })
  }
  const { fetchedAt, cache } = response
  const json = parseJson(response.body)
  if (!json.ok) {
    throw new SourceSchemaError({
      ...fields,
      fetchedAt,
      cache,
      issues: NOT_JSON,
    })
  }
  const parsed = definition.response.safeParse(json.value)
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
    body: response.body,
    fetchedAt,
    cache,
  }
}
