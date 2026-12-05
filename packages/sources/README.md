# @poe2/sources

One adapter per external source. An adapter says how to call the source (rate
limit, cache TTL, endpoints) and what each response must look like (a zod
schema). Call an adapter only through `fetchSource`: it validates the
response, so nothing downstream sees a value that was not validated.

## Define an adapter

```ts
import { defineEndpoint, defineSource } from '@poe2/sources'
import { z } from 'zod'

export const demo = defineSource({
  name: 'demo',
  rateLimit: { rules: [{ hits: 1, periodS: 2, restrictS: 0 }] },
  cacheTtlMs: 300_000,
  endpoints: {
    item: defineEndpoint({
      params: z.object({ id: z.string() }),
      url: params =>
        `https://demo.test/item?id=${encodeURIComponent(params.id)}`,
      response: z.object({ id: z.string(), name: z.string() }),
      cacheTtlMs: 3_600_000,
    }),
  },
})
```

- `rateLimit` and `cacheTtlMs` are the source's settings. `cacheTtlMs` is
  required; `0` means "not cached". An endpoint may set its own
  `cacheTtlMs`. The rate limit is shared by all endpoints of the source.
- Wrap every endpoint in `defineEndpoint`. Without it, `url` gets untyped
  params.
- `sourceSettings` refuses an adapter with no rate-limit rule, a rule with
  `hits` or `periodS` below 1, or a TTL that is negative or not finite.

## Call it

```ts
import { createHttpClient, defaultSources } from '@poe2/core'
import { fetchSource, sourceSettings } from '@poe2/sources'

const http = createHttpClient({
  config,
  logger,
  sources: { ...defaultSources, ...sourceSettings([demo]) },
  cache: { store },
})
const { data, fetchedAt, cache } = await fetchSource(http, demo, 'item', {
  id: 'a',
})
```

`sourceSettings` turns adapters into the client's source settings, so a
source is described in one place. Two adapters with the same name throw. A
client built without the adapter's settings does not compile.

`fetchSource` parses the params, builds the URL, calls `http.getCached`,
checks the status, parses the JSON and validates it. `data` is typed from the
endpoint's schema. An unknown endpoint name or wrong params are compile
errors; if a cast gets past the types, they throw a plain `Error` or zod's
`ZodError` before any request.

## Errors

| Error                 | `code`                 | When                                       |
| --------------------- | ---------------------- | ------------------------------------------ |
| `SourceResponseError` | `POE2_SOURCE_RESPONSE` | any status other than 200 (has `status`)   |
| `SourceSchemaError`   | `POE2_SOURCE_SCHEMA`   | a 200 that is not JSON or fails the schema |

Both extend `SourceError` and carry `source`, `endpoint` and `url` (query
values redacted). `SourceSchemaError` also has `fetchedAt`, `cache`,
`issueCount` and `issues`: the first 20 as `{ path, message }`. No part of
the response body is in either error.

The client's own errors pass through unchanged: `HttpAuthError` (401/403),
`HttpStatusError` (retries used up), `RateLimitWaitError`, `HttpRequestError`
(unknown source) and network errors.

## Rules

- `GET` only. An adapter sends no headers and no body.
- **No secret and no personal identifier in a URL**, in the path or in the
  query: no token, no account or character name. The cache key stores the
  full URL, and an error's `url` keeps the path and the query keys.
- `url()` returns an absolute `https` URL on the source's own host and
  encodes every param with `encodeURIComponent`. `fetchSource` refuses any
  other scheme before the request, with a plain `Error` that doesn't quote
  the URL. Plain `http` is accepted only for a server on this machine
  (`localhost`, `127.0.0.1`, `[::1]`), which is what tests use. The host is
  not checked.
- Use `fetchedAt` for freshness. Never read the `Age` header; `fetchSource`
  returns no headers.
- A field the source adds is not drift: zod drops unknown keys. A missing or
  retyped field is drift. So is an empty list, when the schema says
  `.min(1)`.
- A 200 with a bad body is still cached. Calls inside the TTL fail with the
  same `SourceSchemaError` and `cache: 'hit'`.
- Issue messages from zod's own checks hold paths and expected types, not
  values. Two exceptions can show key names from the response: strict
  objects (`unrecognized_keys`) and the paths of record schemas. A custom
  `refine` message is yours: never put the value in it.
