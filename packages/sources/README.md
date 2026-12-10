# @poe2/sources

One adapter per external source. An adapter says how to call the source (rate
limit, cache TTL, endpoints) and what each response must look like (a zod
schema). Call an adapter only through `fetchSource`, or `ctx.sources.fetch` in
a tool or a job: it validates the response, so nothing downstream sees a value
that was not validated.

## Define an adapter

```ts
import { defineEndpoint, defineSource } from '@poe2/sources'
import { z } from 'zod'

export const demo = defineSource({
  name: 'demo',
  origin: 'https://demo.test',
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
    search: defineEndpoint({
      method: 'POST',
      params: z.object({ q: z.string() }),
      url: () => 'https://demo.test/search',
      body: params => ({ query: params.q }),
      response: z.object({ ids: z.array(z.string()) }),
    }),
  },
})
```

- `origin` is the source's scheme, host and port, written as `URL.origin`
  prints it: `https://demo.test`, with no path, no trailing slash, no upper
  case and no default port. It is required. The client refuses any request
  of this source to another origin (see Rules).
- `rateLimit` and `cacheTtlMs` are the source's settings. `cacheTtlMs` is
  required; `0` means "not cached". An endpoint may set its own
  `cacheTtlMs`. The rate limit is shared by all endpoints of the source.
- Wrap every endpoint in `defineEndpoint`. Without it, `url` gets untyped
  params.
- A `GET` endpoint parses its body as JSON. `parse: 'text'` hands the
  schema the body as a UTF-8 string instead, for an HTML page or a text
  file: `response: z.string().min(1)`.
- An endpoint is a `GET` unless it says `method: 'POST'`. A POST endpoint
  needs `body(params)`: what it returns is sent as JSON. It cannot set
  `cacheTtlMs`, and a GET endpoint cannot have a `body`; both are compile
  errors.
- Add the adapter to the `adapters` list in `src/adapters.ts`. The server
  builds its client from that list, so a new adapter is one file and one
  entry there.
- `sourceSettings` refuses an adapter whose `origin` is not exactly an
  origin or is not `https` (plain `http` only for this machine), an adapter
  with no rate-limit rule, a rule with `hits` or `periodS` below 1, a TTL
  that is negative or not finite, or an adapter whose `origin` is on a
  links-only site (see Rules). The adapter list test calls it on every
  adapter, so adding such an adapter fails the tests.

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
const { data, body, fetchedAt, cache } = await fetchSource(http, demo, 'item', {
  id: 'a',
})
```

`sourceSettings` turns adapters into the client's source settings, so a
source is described in one place. Two adapters with the same name throw. A
client built without the adapter's settings does not compile.

`createSources(http)` binds the client once and returns
`{ fetch(adapter, endpoint, params) }`, with the same types and errors as
`fetchSource`:

```ts
import { createSources } from '@poe2/sources'

const sources = createSources(http)
const { data } = await sources.fetch(demo, 'search', { q: 'boots' })
```

The server does this at startup, over the `adapters` list. Tools and jobs get
the result as `ctx.sources` and never build a client of their own.

`fetchSource` parses the params, builds the URL, calls `http.getCached` (or
`http.request` for a POST), checks the status, parses the JSON and validates
it. `data` is typed from the endpoint's schema; `body` is the bytes `data` was
parsed from, for a job that puts them in the raw store: the response as
received, or on a cache `hit` or `revalidated` the stored bytes of the pull
that filled the cache. A POST result always has
`cache: 'bypass'`. An unknown endpoint name or wrong params are compile
errors; if a cast gets past the types, they throw a plain `Error` or zod's
`ZodError` before any request.

### Keep the bytes, then parse

A job that stores what it downloaded before parsing it (the raw store) calls
the two halves of `fetchSource` itself:

```ts
const raw = await sources.fetchRaw(repoe, 'mods', {})
await rawStore.put('repoe', 'mods', label, raw.body, {
  contentType: raw.contentType ?? 'application/json',
})
const { data } = sources.parse(repoe, 'mods', raw)
```

`fetchSourceRaw` (and `sources.fetchRaw`) returns `{ body, contentType,
lastModified, fetchedAt, cache, url }` for a 200 and throws
`SourceResponseError` for any other status, without parsing anything.
`lastModified` is the `Last-Modified` header as a `Date`, left out when it is
missing or unreadable; `url` has its query values redacted. `parseSourceBody`
(and `sources.parse`) runs the endpoint's JSON or text parse and its schema
on that body and throws `SourceSchemaError` as `fetchSource` does. A body
that fails its schema has then already been stored.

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
(unknown source), `HttpOriginError` (the URL is not on the adapter's origin;
nothing was sent), `HttpForbiddenUrlError` (the URL is on the Path of Exile
forum; nothing was sent), `HttpDeniedHostError` (the URL is on a links-only
site; nothing was sent) and `HttpNetworkError` (the source could not be reached, or
the connection broke while the body was read).

## Rules

- `GET`, or `POST` with a JSON body. An adapter sends no other header than
  the POST's `content-type: application/json`.
- A POST is never cached and never retried: every call reaches the source,
  and a 429, a 503 or a broken connection fails at once. It is rate-limited
  like a GET, on the source's one limiter. A `body()` whose result is not
  JSON (`undefined`, a function) throws a plain `Error` before any request.
- **No secret and no personal identifier in a URL or in a POST body**: no
  token, no account or character name, in the path, in the query or in what
  `body()` returns. The cache key and the recorded fixtures store the full
  URL, a POST fixture stores the request body, and an error's `url` keeps
  the path and the query keys.
- `url()` returns an absolute `https` URL on the adapter's `origin` and
  encodes every param with `encodeURIComponent`. `fetchSource` refuses any
  other scheme before the request, with a plain `Error` that doesn't quote
  the URL. Plain `http` is accepted only for a server on this machine
  (`localhost`, `127.0.0.1`, `[::1]`), which is what tests use.
- Every URL an endpoint returns must be on the adapter's origin: same
  scheme, host and port. The client compares the parsed URL with the origin
  it was built with (from `sourceSettings`, not from the adapter object a
  caller passes) and throws `HttpOriginError` before it waits on the rate
  limit, reads the cache or sends anything. The error names the source and
  its origin, never the refused URL. A redirect is not followed: it comes
  back as a `SourceResponseError`.
- **No request to the Path of Exile forum.** A URL on `pathofexile.com` or
  `pathofexile2.com` (any subdomain) whose first path segment is `forum` is
  refused with `HttpForbiddenUrlError` (`POE2_HTTP_FORBIDDEN_URL`), by
  `fetchSource` right after `url()` and again by the client before it sends
  anything. The site's terms forbid automated access to the forum; patch
  notes come from gggtracker instead.
- **No request to a links-only site.** `maxroll.gg` and `mobalytics.gg`, any
  subdomain (`DENIED_HOSTS` in `@poe2/core`), forbid automated access in
  their terms or robots.txt: we store links to their guides, never their
  text. `sourceSettings` refuses an adapter whose `origin` is on one of
  them; `fetchSource` refuses an endpoint whose `url()` lands on one, right
  after `url()`, with `HttpDeniedHostError` (`POE2_HTTP_DENIED_HOST`); and
  the client refuses any such URL for every source, before it waits on the
  rate limit, reads the cache or sends anything. The error names the host,
  never the path or query. A redirect to such a host comes back as a
  response and is never followed. Recorded fixtures are checked too: no
  recorded URL may be on a denied host.
- One adapter is one origin. A source that lives on two hosts is two
  adapters, each with its own name, rate limit and cache settings.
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

## Fixtures

Adapter tests replay real responses that were recorded once. A fixture is
one file per endpoint call under `fixtures/`, and the record list in
`src/fixtures.ts` says which calls are recorded.

A replay test runs the real client (rate limit, retry, cache) over one
fixture, with no network:

```ts
import { replayClient } from '@poe2/sources/testing'

const { http, close } = await replayClient('poe-ninja/leagues.json', {
  adapters: [poeNinja],
})
const { data } = await fetchSource(http, poeNinja, 'leagues', {})
await close()
```

- `replayClient` takes one fixture file, a list of files, or the entries
  `readSnapshotEntries` (`@poe2/core/http-snapshots`) read from them, which a
  test may edit first. A request the fixtures do not hold fails with "No
  snapshot found"; the same request in two files is refused, naming both.
- It also returns its memory `cacheStore`, so a test can check what was
  cached (`cacheStore.size()`).
- A missing, unparsable or rule-breaking fixture fails when the client is
  built, with an error that names the file.
- Use fake timers: the source's rate limit applies in tests too.

### Recording

```
pnpm fixtures:record
```

This sends one real request per entry of the record list, so run it only
when a source changed or an entry was added. It needs `HTTP_CONTACT` (the
contact goes to the source in the User-Agent and is not written to the
file). All entries of a source go through one client, so the source's rate
limit holds.

The script saves an entry only when it recorded exactly one request (a `GET`,
or a `POST` with a body) with one
response, with status 200 (or the status the entry declares), no `content-encoding` and a body of at most 5 MB,
and when the contact is in none of the things the file keeps: the URL, the
request body, the response body and the kept response headers. The contact is looked for in any letter
case, as it is, JSON-escaped (`\/`) and percent-encoded; any other encoding
of it is not detected. A retried 503, an undeclared 404, a compressed body or a response
that echoes the User-Agent saves nothing and leaves the old file. The exit
code is 0 only when every entry was saved and still matches its schema.

To add a recording: add an entry with `recordEntry(adapter, endpoint,
params, file)`, run the script and commit the new file. `file` is a
relative `.json` path with `/` separators. Each part starts with a letter or
a digit, holds only letters, digits, `.`, `_` and `-`, doesn't end in a dot
and isn't a name Windows reserves (`CON`, `NUL`, …). A test checks that the
files on disk are exactly the record list.

An entry may pass `{ scrub }` as a fifth argument: a function from the
response bytes to the bytes to keep. It runs on each saved response body
before the file is written back, so a source whose text we may not commit
(gggtracker's post bodies) is recorded with its real shape and synthetic
text. The replay test still checks the scrubbed body against the schema.

An entry whose params come from another answer uses
`recordEntryAfter(adapter, endpoint, after, params, file)`: `params` gets the
data an earlier entry of the same adapter recorded for the `after` endpoint
(the current league from `leagues`). The run stops before any request when no
earlier entry, or more than one, records that endpoint; when that entry was
not saved cleanly, this one is reported as `not saved: needs <after>`.

An entry may also set `trim(body)`, which cuts the recorded body down before it
is saved (`save(file, { transformBody })`). The size and contact checks run
on the trimmed body, and the trimmed body must still match the endpoint's
schema, or nothing is saved. A trim that throws saves nothing and its
message is reported. A trim runs before the checks; a scrub after them.

`recordEntryAt(adapter, endpoint, paramsAt, file, { scrub, trim, status })`
builds the params from the time the entry is recorded: `paramsAt(now)`. The
replay test calls it with the file's recorded `timestamp`, so it asks for
the same request. An entry has `params`, an `after` or a `paramsAt`, never
two.

`{ status: 404 }` declares that the request answers 404: the script saves
that one 404 response as the fixture (a 200 is refused with `expected HTTP
404, got 200`) and keeps no data from it, so no `after` entry can read it.
The replay test expects a `SourceResponseError` with that status, and a test
checks that each file holds the status its entry declares, so a stray 404 is
never committed. A declared status cannot have a trim.

The `ggg` entries depend on the clock: the hour is the last complete hour,
and the 404 is the current hour. Never record in the first or last
2 minutes of an hour. A ggg replay that fails with "No snapshot found" was
recorded across an hour boundary: record it again.

When a source changes:

1. Run `pnpm fixtures:record`. It saves the new response and exits 1 with
   the path that no longer matches.
2. `pnpm test` fails on the replay test with the same `SourceSchemaError`.
3. Fix the schema, and the code that reads the field.

### What a fixture holds

Record and replay is undici's `SnapshotAgent`, through
`@poe2/core/http-snapshots`; this package has no recorder of its own.
`SnapshotAgent` is experimental in undici 8 and prints a warning once per
process. The fixture tests fail if an upgrade renames or drops a field the
checks read; a field it adds is not checked.

A fixture holds the request method and an `https` URL with no credentials
(plain `http` only for a server on this machine), the request body (empty for
a `GET`, the JSON that was sent for a `POST`), no request header other than
`accept`, undici's own `hash`,
`callCount` and `timestamp`, and these response headers only:
`content-type`, `etag`, `last-modified`, `cache-control`, `age`. Cookies, `cf-ray` and every other header are
dropped before the file is written, and a test checks every committed
fixture against the same list. The body is stored as base64, at most 5 MB
decoded, so a diff does not show what changed; the failing replay test names the path instead.

A replay matches a POST on its body byte for byte: other params, or the same
JSON with other spacing or key order, find no snapshot. Any method other than
`GET` and `POST`, a `GET` with a body and a `POST` without one are refused,
when recording and when a fixture is loaded.

## poe.ninja

The `poeNinja` adapter follows poe.ninja's API rules:

- every request carries a User-Agent with a contact (`HTTP_CONTACT`);
- responses are cached for 5 minutes and revalidated with `ETag`, when the
  client has a cache store. Without one every call reaches poe.ninja, held
  back only by the rate limit;
- calls are sent at least 2 seconds apart. The limit counts from when a
  request is written to the socket, so a call made while an earlier one is
  still connecting waits for it;
- requests go to `https://poe.ninja` only;
- calls are made from the server only, never from a browser.

It has one endpoint, `leagues`: the list of `{ id, name }` that every
economy call needs.

## gggtracker

The `gggtracker` adapter reads `https://gggtracker.com/activity.json`, a
feed of Grinding Gear Games staff posts on the Path of Exile forum and on
Reddit. It is how the patch notes reach us: the forum itself is never
fetched (see Rules).

- calls are sent at least 2 seconds apart and are never cached (each run
  wants the live page);
- one endpoint, `activity`, with an optional `next` cursor (letters, digits,
  `_` and `-`, at most 200) for the next, older page;
- the response is `{ activity, next }`. `next` is missing or `null` on the
  last page;
- an item is `{ type, data }`. A `forum_post` must have `id`, `thread_id`,
  `forum_id` (integers), `thread_title`, `forum_name`, `poster`, `body_html`,
  `host` (strings) and `time` (ISO 8601 with an offset), or the page fails
  with `SourceSchemaError`. Other types (`reddit_comment`, a new one) pass
  untouched; `isForumPostItem(item)` tells them apart.

The recorded fixture `gggtracker/activity.json` keeps the page's real ids,
threads, forums, posters, titles and times, but every `body_html` is
replaced by a short synthetic stand-in when it is recorded: no GGG text is
committed.

## trade2

The `trade2` adapter reads the Path of Exile 2 trade site's data API on
`https://www.pathofexile.com`.

- it is `localOnly`: a hosted process refuses it with `SourceRefusedError`
  before any request is made, and a hosted client is built without it;
- calls are sent at least 5 seconds apart and cached for 5 minutes;
- a 429 is never retried, GET or POST: the call ends with
  `RateLimitWaitError` (`reason: '429'`, `neededMs` the limiter's wait from
  `Retry-After`, 60 s without it, or a longer `-State` restriction). The next
  call sleeps out a block that fits its wait budget, or fails at once with
  `reason: 'wait'` and sends nothing;
- `leagues`: `{ result: [{ id, realm, text }] }` with 1 to 200
  entries. PoE2 leagues have `realm: "poe2"`; `id` is the league name, 1 to
  100 characters with no control character. Anything else is a
  `SourceSchemaError`;
- `search`, a POST to `/api/trade2/search/poe2/{league}` (the league
  URL-encoded), params `{ league, body }`. The body must hold
  `query.status.option` (`available`, `securable`, `online`, `onlineleague`
  or `any`) and may hold a `sort` object; every other key is sent as given.
  Response `{ id, result, total }`: `id` is the query id (the query gzipped
  and base64url-encoded: letters, digits, `-`, `_`, up to 4096 characters),
  `result` up to 100 result hashes (letters and digits), `total` an integer
  of 0 or more. A POST is never cached;
- `fetch`, a GET of `/api/trade2/fetch/{hashes}?query={queryId}`, params
  `{ queryId, hashes }` with 1 to 10 hashes. Response `{ result }`, one entry
  per hash, `null` for a delisted one. Each entry needs `id`, a `listing`
  (`method`, an ISO `indexed`, `price` `{ amount, currency }` or none,
  `account` `{ name, online }` with `online` `null`, `false` or an object)
  and an `item` whose every `*Mods` key but `pseudoMods` is a list of
  `{ description, domain, hash? }`. Ids that could change the URL's shape are
  refused before any request.

`toListing(result)` turns a fetched entry into a `Listing`: `price` without its
`type`; seller status `offline` for `online` `null` or `false`, `afk` for
`{ status: 'afk' }`, else `online`; `fee` only when it is a number; `mods` in
the item's key order, each with `source` (the `domain` when it is a known mod
source, else `'other'`), `domain`, `statId` (the hash without `stat.`, `null`
without a hash) and `text` (`[A|B]` written as `B`, `[A]` as `A`).

Run a price-check search with `searchListings(sources, { league, body,
limit })`: it searches, then fetches the first `limit` results (1 to 100,
default 20) 10 at a time, one request after another, and returns `{ total,
instantBuyout, listings, queryId, hashes, cache }`. `instantBuyout` is true
when the status is `securable`. Delisted results are left out; a chunk that
fails fails the whole call, with no partial result. `searchTrade2` and
`fetchTrade2Listings` are the two steps, for a caller that fetches more of a
search later.

- **Search memo.** The same league and body (keys in any order, arrays in
  order) on the same `sources` within 5 minutes (`SEARCH_MEMO_TTL_MS`) is
  answered from memory, `cache: 'hit'`, with no request; a hit does not
  extend it. At most 100 searches (`SEARCH_MEMO_MAX`) are kept per `sources`,
  the oldest dropped first. A failed search keeps nothing. The server builds
  one `sources` per runtime, so every tool call shares it. A fetch is a GET
  and the 5-minute cache answers a repeated one, so a repeated price check
  within 5 minutes sends no request.
- **The first fetch waits.** Until the site's rate-limit headers have been
  seen, a call follows the static 1 per 5 s rule, so the fetch right after
  the first search waits up to 5 s. After that, search and fetch follow
  their own policies from the headers.

Record the trade2 fixtures alone with `pnpm fixtures:record -- --source
trade2` (leagues, then a search for rare rings, then a fetch of its first 3
results). The search runs on the first temporary `poe2` league of the list,
or `Standard` when none is listed; `TRADE2_RECORD_LEAGUE` moves a temporary
league to the front first. The fetch fixture keeps no whisper, stash or
character name, and seller names are replaced by `Seller1#0001`… This is not
`pnpm fixtures:record:trade2`, which records the `trade2-data` adapter.

## ggg

The `ggg` adapter reads GGG's hourly currency exchange digest on
`https://web.poecdn.com`, with no login.

- one endpoint, `currency-exchange`, params `{ hour }`: the hour's id in
  Unix seconds, a positive multiple of 3600. URL
  `/api/currency-exchange/poe2/{hour}`;
- calls are sent at least 5 seconds apart; an hour is cached for 1 hour and
  never revalidated: GGG sends no `etag` or `last-modified` for a complete
  hour, so the cache has nothing to revalidate with. A digest over the cache's
  entry cap is still returned, not stored, and logged at `warn`;
- `currentHour(now)` is the hour `now` falls in; `lastCompleteHour(now)` is
  the last hour that ended, one minute late (GGG publishes about 30 s after
  the hour), and never the current hour.

Read an hour with `fetchExchangeHour(sources, { hour, leagues })`. It returns
only the markets of `leagues` (at least one, none empty), in source order:

```ts
const result = await fetchExchangeHour(ctx.sources, {
  hour: lastCompleteHour(new Date()),
  leagues: ['Standard'],
})
if (result.status === 'not-published') {
  // ask result.hour - 3600, or wait until result.retryAt
}
```

- `published`: `{ hour, nextChangeId, markets, fetchedAt, cache }`. Each
  market is `{ league, pair, sides }`, `sides` in `pair` order, each with
  `item`, `volumeTraded`, `lowestStock`, `highestStock`, `lowestRatio` and
  `highestRatio`.
- The ratios are whole amounts of each side, read as first item over second
  item of `pair`. "Lowest" can be the higher price of the item you ask about:
  divine/exalted lowest `{1, 460}`, highest `{1, 351}`.
- `not-published`: `{ hour, retryAt }`. GGG answers an hour it has not
  published yet with 404 and `{"next_change_id": <hour>, "markets": []}`.
  A later call for the same hour on the same `Sources` is answered from
  memory until `retryAt` (60 s), with no request; calls already in flight
  each send their own. The adapter never asks another hour:
  the caller steps back.
- An hour that has not started, or is off the hour, throws a `ZodError`
  before any request. Every other 404 or status is rethrown as it came.

A caller that reads the bytes itself (`sources.fetchRaw`) tells the not-published
404 from any other with `isNotPublished(error, hour)`.
`SourceResponseError.body` keeps the first 1,024 bytes of a non-200 body; it
is not enumerable, so logs and JSON leave it out.

## poe2scout

The `poe2scout` adapter reads the economy API on `https://api.poe2scout.com`
(realm `poe2`). Calls are sent at least 2 seconds apart, cached for 5
minutes, and every request carries the contact User-Agent. Seven endpoints,
all GET; the bulk routes (`PriceHistory`, `SnapshotPairs`) are never called.

| Endpoint                 | Params                                             | Result                                            |
| ------------------------ | -------------------------------------------------- | ------------------------------------------------- |
| `leagues`                | none                                               | every league with its prices in the base currency |
| `categories`             | `league`                                           | currency and unique category ids                  |
| `items`                  | `league`                                           | one request, every item with its current price    |
| `currencies-by-category` | `league`, `category`, `page` (default 1)           | one page of 200 items with `priceLogs`            |
| `hourly-history`         | `league`, `itemId`, `count` (max 1000), `endTime?` | hourly points                                     |
| `daily-history`          | `league`, `itemId`, `count` (max 400), `endDate?`  | open, high, low, close, average, volume per day   |
| `snapshot-history`       | `league`, `count` (max 1000), `endEpoch?`          | market cap and volume per hour                    |

- every series comes out oldest first, and the order is checked: a source that
  changes it fails with `SourceSchemaError`;
- window ends (`endTime`, `endDate`, `endEpoch`) are exclusive: to page back,
  pass the oldest time you got. `hasMore` says whether older data exists;
- hourly labels are anchored to the request's end. Without an hour-aligned
  `endTime` the same hour gets a different instant on each fetch, so callers
  that store points pass an aligned one;
- times are UTC instants (`toISOString()`); a daily stat is midnight UTC;
- a `null` in `priceLogs` is a gap, never a price. A price of `0` is a price;
- no result carries a currency except `baseCurrency` (daily, snapshots) and
  the league's own. Prices with no `baseCurrency` are in the league's base
  currency, from `leagues`;
- numbers must be JSON numbers; a numeric string is a `SourceSchemaError`;
- an unknown league is a 400 (`SourceResponseError`); an unknown item is an
  empty answer, except `daily-history`, which answers 404. Check ids against
  `items` or `categories` before reading an empty answer as "no data";
- a full walk of the 17 currency categories is 34 seconds of rate limit, over
  the default 30 second wait: a caller that walks them sets `maxWaitMs`.

## trade2-data

The `trade2-data` adapter reads the static data the PoE2 trade site ships, on
the same origin as `trade2` (`https://www.pathofexile.com`). It has four
endpoints, listed in `trade2DataDatasets`, each `/api/trade2/data/<name>`:
`stats`, `items`, `static` and `filters`. Each is registered with the raw
store.

- **Not `localOnly`.** The data is public and only read, and the shared
  database is filled from any process that can reach the trade site, so a
  hosted process may fetch it. `trade2` (the league list) stays local only.
- **Not cached (`cacheTtlMs: 0`).** An import reads all four bodies of one
  game version; a cached body next to fresh ones would mix two versions.
- At most 1 request every 5 seconds, as `trade2`.
- Every body is `{ result: Group[] }`. A group has an `id` and a list of
  entries (`entries`, for `filters` `filters`); the schemas check only the
  fields an import reads and keep the rest. `result` must hold a group and
  at least one group must hold an entry, or the body fails with
  `no entries`. A single group may be empty: `static` has an empty `Misc`
  group, and its `label` may be `null`.

### Re-recording the trade2-data fixtures

```
pnpm fixtures:record:trade2
```

This makes 4 requests and keeps a slice of each body in
`fixtures/trade2-data/`. The trims in `src/trade2-data-fixtures.ts` pick by
rule, not by id, so a new game version cannot make them fail on a vanished
entry:

- `stats`: the first 10 entries of each group, plus every entry of the first
  2 stat ids that appear more than once (one id can have two texts);
- `items`: the first 10 of each group, plus the first 2 unique items and the
  first entry with a `disc`;
- `static`: the first 5 of each group, plus the group's first `sep` row;
  empty groups stay;
- `filters`: kept whole (about 13 KB).

`src/trade2-data-replay.test.ts` replays the four files.

## openrouter

The `openrouter` adapter reads OpenRouter's stored record of one model call
(`generation`: its cost, tokens and provider), which appears a few seconds
after the call. It needs the API key as a bearer header, so a caller passes it
per call as the fourth argument of `Sources.fetch` (`{ headers }`); a request
with an `authorization` header is never cached. The rate limit is one request
a second, and a 404 (the record is not there yet) is a `SourceResponseError`,
not retried. Only `@poe2/model` calls it. It has no recorded fixture, because
recording needs a key; `openrouter.test.ts` covers it.

## Backfill adapters

`@poe2/sources/backfill` holds the adapters of the one-off history backfill
(`pnpm backfill`, see the root README). They are not in `adapters`, so the
server and the job worker never load them, and lint refuses the import in
`packages/tools` and `packages/jobs`.

- `poeNinjaBackfill` is named `poe-ninja`, like `poeNinja`, so it shares its
  rate limit. It adds `exchange-overview`, `exchange-details`,
  `unique-overview` and `unique-history` to `leagues`.
- `poe2scoutBackfill` is named `poe2scout` (`https://api.poe2scout.com`,
  1 request per 2 s) with `leagues`, `items` and `daily-history`.
- `poe2scoutBackfill` shares its name and limiter with `poe2scout`.
- Both cache nothing and wait up to 15 minutes for the rate limiter, longer
  than the 60 s a 429 without `Retry-After` blocks a source.
- Their response schemas check only the fields the backfill reads. The raw
  store accepts every (source, endpoint) pair of both (`rawRegistry`).
- Call them with `fetchRaw`, which returns the status and the body bytes
  unparsed instead of throwing on a non-200.

## RePoE

The `repoe` adapter reads the RePoE export of PoE2 game data at
`https://repoe-fork.github.io/poe2/`. It has the `index` page (HTML, read as
text: its title carries the export's label, `PoE2 version 0.5.5.10`) and one
endpoint per dataset, listed in `repoeDatasets`: `item_classes`,
`base_items`, `mods`, `mods_by_base`, `stat_value_handlers`,
`stat_translations` (the file `stat_translations/stat_descriptions.min.json`,
a JSON array), `stats_by_file`, `uniques`, `flavour`, `skill_gems`,
`ascendancies`, `augments`, `keywords` and `tag_details`. Each is
`<name>.min.json` and every one is registered with the raw store.

- **Not cached (`cacheTtlMs: 0`).** An import reads every file of one
  export. A cached file next to fresh ones would mix two exports, hide a
  change from the raw-hash check and could record the previous export's
  label.
- At most 2 requests a second, as politeness: an import is 15 requests.
- The schemas check only the fields an import or a query reads (a mod's
  `domain`, `generation_type`, `type`, `required_level`, `stats`, `text`; a
  base's `item_class` and `tags`; the stat texts and handlers the renderer
  uses; a unique's `name` and `visual_identity.id`). Other fields may come
  and go. An empty dataset fails with `no records`.

### Re-recording the RePoE fixtures

```
pnpm fixtures:record:repoe
```

This downloads the whole export (about 30 MB) and keeps a slice of it in
`fixtures/repoe/`, one file per endpoint, each well under 1 MB. The trims in
`src/repoe-fixtures.ts` run in dependency order and keep:

- the bases Rusted Cuirass (`FourBodyStr1`), Iron Ring (`FourRing1`) and the
  first one-hand mace with the tag set
  `ezomyte_basetype,mace,one_hand_weapon,onehand,weapon,default`, their item
  classes, their whole `mods_by_base` tag sets and every mod those sets
  name, plus the bases' implicits;
- the mods `IncreasedLife13`, `FireDamagePrefixOnWeapon8_`,
  `AddedFireDamage1`, `LifeRegeneration1`, `LifeLeech1` and
  `ReducedLocalAttributeRequirements1`;
- the `stat_translations` entries for those mods' stats, plus the
  `all_damage_can_ignite` entry and its identical repeat; the handlers those
  entries name; the `stats_by_file` templates of those stats;
- every `Grip of Kulemak`, `Astramentis` and `Andvarius` unique and the
  flavour text whose key is one of their visual ids;
- the first active and support gem, the first ascendancy, the first 2
  augments, the first 3 keywords and the bases' tags in `tag_details`.

A seed missing from the export stops the recording and names it: change the
seed in `repoeSeeds`, then record again. `src/repoe-replay.test.ts` replays
all 15 files together.
