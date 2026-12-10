# PoE2 Copilot

A personal Path of Exile 2 assistant: economy trends, price checks from pasted
item text, a build coach and a knowledge base.

## Prerequisites

**Node 26** through [fnm](https://github.com/Schniz/fnm), which reads `.nvmrc`
on macOS and Windows.

- macOS: `brew install fnm`, then add `eval "$(fnm env --use-on-cd)"` to `~/.zshrc`.
- Windows: `winget install Schniz.fnm`, then add
  `fnm env --use-on-cd --shell powershell | Out-String | Invoke-Expression`
  to your PowerShell profile.

Then, from the repo root:

```
fnm install
fnm use
```

**pnpm** 11 or newer installed globally (`npm install -g pnpm`). It switches
itself to the version pinned in `package.json` (`packageManager`), so no
corepack is needed.

**Docker Desktop** (macOS and Windows) with Compose v2, for the local
database.

## Install

```
pnpm install
```

Install fails on Node older than 26 on purpose (`engineStrict` in
`pnpm-workspace.yaml`).

## Configuration

Copy the example file at the repo root:

```
cp .env.example .env
```

On Windows: `copy .env.example .env`.

- Variables come from the real environment first, then from `.env` at the
  repo root. Set `ENV_FILE` to load a different file (relative to the repo
  root).
- Without `NODE_ENV` the default is `production`, which writes JSON logs. Set
  `NODE_ENV=development` for pretty logs.
- An invalid value stops startup with a message that names the variable.
- `DATABASE_URL` is the only way code finds the database; `TEST_DATABASE_URL`
  is the one integration tests use, and its database name must end in `_test`.
  Both are secrets, so they never reach logs or startup errors. The server
  starts without them; code that opens the database fails with a message
  naming the missing one.
- `HTTP_CONTACT` is required by the server and the HTTP client (not by
  database tools): your email or an `https://` URL. It goes into the
  User-Agent of every request to an external source
  (`poe2-copilot/<version> (contact: …)`).
- `LOCAL_USER_ID` (optional uuid) is the user that stdio and a local HTTP
  server act as, since they have no login: the id of a row in `users`.
  `LOCAL_USER_ROLE` (`admin` or `member`, default `admin`) only matters
  with it. Unset means no user. A hosted server ignores it and warns; the chat
  never reads it.
- `OPENROUTER_API_KEY` (secret, optional) is the key for every model call. The
  chat refuses to start without it; the worker and the tools server start
  without it, and a model call then fails with a message that names it.
  `MODEL_CHAT`, `MODEL_TITLE`, `MODEL_SUMMARY` and `MODEL_MEMORY` name the
  OpenRouter model of each purpose (default `anthropic/claude-haiku-5.5`),
  `MODEL_REASONING_EFFORT` (`none`, `minimal`, `low`, `medium`, `high` or
  `xhigh`; default `low`) and `MODEL_MAX_OUTPUT_TOKENS` (default `4000`). Every
  model call goes through `@poe2/model`: see `packages/model/README.md`.
- `HTTP_MAX_WAIT_MS` (default `30000`) is the longest a request may wait for
  a rate-limit slot before it is rejected.
- To add a secret, add it to the schema in `packages/core/src/config.ts` and
  to `secretKeys`. It is then redacted from logs, both as a field and by
  value (raw, JSON-escaped and URL-encoded). Other encodings, such as
  base64 in a Basic auth header, are not caught: don't log them.
- Wrap each request and job in `withLogContext({ requestId })` or
  `withLogContext({ jobId })` so every log line inside carries the id.

Run the server:

```
pnpm --filter @poe2/server start
```

It serves `http://127.0.0.1:8787` (`HTTP_PORT` changes the port). Locally it
listens on `127.0.0.1` only and has no auth, so never expose it; the hosted
server below is the one that takes a token.

Run the job worker, a separate process, next to it:

```
pnpm worker
```

It needs `DATABASE_URL`, `HTTP_CONTACT` and a migrated database
(`pnpm db:migrate`). A job handler gets the HTTP client, the sources and the
database as `ctx.http`, `ctx.sources` and `ctx.db`.
`JOBS_DISABLED_SCHEDULES` (comma-separated job names) turns off those jobs'
schedules; `JOBS_DISABLED` also keeps this worker from taking them when sent.
See [`packages/jobs/README.md`](packages/jobs/README.md).

## Tools and MCP

A tool is a name, a description, a zod input schema, a zod output schema and
a handler. Every tool
lives in `packages/tools/src/`: add one file there and one entry in the list in
`packages/tools/src/index.ts`. The same tools are served three ways:

| Transport           | Where                                                 |
| ------------------- | ----------------------------------------------------- |
| MCP over stdio      | `pnpm --filter @poe2/server mcp`, used by `.mcp.json` |
| MCP Streamable HTTP | `POST http://127.0.0.1:8787/mcp`                      |
| JSON over HTTP      | `GET /tools`, `POST /tools/:name` with a JSON body    |

`POST /tools/:name` answers `200 { result }`, `400` for invalid input or JSON,
`404` for an unknown tool, `422 { message }` when the tool refuses the call and
`500 { requestId }` when it fails. The request id matches the server's log line.

**Claude Code.** The repo's `.mcp.json` registers the `poe2` server. Start
Claude Code **at the repo or worktree root**: the server path in `.mcp.json` is
relative to the folder Claude Code starts in. Approve the `poe2` server once
when asked. Claude Code runs `node` from its own environment, so that must be
Node 26 (`fnm default 26`).

**What a handler gets.** The server builds one HTTP client, and one database
pool when `DATABASE_URL` is set, at startup, and closes them on shutdown.
Every tool call gets them in its context:

```ts
import { poeNinja } from '@poe2/sources'
import { defineTool, requireDb } from '@poe2/tools'
import { z } from 'zod'

export const leagues = defineTool({
  name: 'leagues',
  description: 'Lists the current leagues.',
  input: z.object({}),
  output: leaguesOutput, // from @poe2/shapes
  handler: async (_input, ctx) => {
    const { data, fetchedAt } = await ctx.sources.fetch(poeNinja, 'leagues', {})
    const db = requireDb(ctx)
    // …
    return { leagues: data, fetchedAt }
  },
})
```

- `ctx.sources.fetch(adapter, endpoint, params)` calls a source through the
  shared client: rate limit, retries, response cache and schema validation.
- `ctx.db` is the database, or `undefined` when the server runs without
  `DATABASE_URL`. `requireDb(ctx)` returns it, or answers the caller "This
  tool needs the database, and this server has none (DATABASE_URL is not
  set)".
- `ctx.jobs` starts and reads jobs marked `chat: true` (trigger `tool`), or is
  `undefined` without `DATABASE_URL`; `requireJobs(ctx)` returns it or answers
  the same message. A tool may import `@poe2/jobs` for types only: lint
  rejects a value import of it, by package or by path.
- **A tool never builds a client or a pool.** Lint rejects, in
  `packages/tools/src/`, `createHttpClient`, `createDb`, `createPool`,
  `installJobSchema`, `migrateDatabase`, `pg`, `pg-pool`, `pg-boss`,
  `drizzle-orm/node-postgres`, `node:module`, any `import()` and the test
  helpers of `@poe2/sources` and `@poe2/db`, on top of the network modules.
  Test files are exempt.
- `ctx.user` (`{ id, role }`) is who is calling and `ctx.signal` aborts when the
  caller stops waiting; both are optional and set by the server, never by the
  model. `requireUser(ctx)` returns the user or answers "This tool needs a
  signed-in user, and this caller has none". A test fails for an input field
  named `user`, `userId`, `owner`, `ownerId` or `accountId` (at any depth, any case,
  `_` and `-` ignored): a tool reads the user from the context.
- A tool declares `offeredIn` (`['chat', 'mcp']` by default), `role`
  (`'member'` by default; `'admin'` for the job tools and `import_guide_links`,
  which are MCP-only) and `timeout` (`'short'` by default, `'long'` for a tool
  that waits on the network, such as `economy_leagues`); read them from
  `registry.get(name)`, and list a surface with `registry.offeredIn('chat' | 'mcp')`.
  `GET /tools` and the MCP list show only the MCP tools, and a call to a tool
  not offered on the caller's surface answers `unknown_tool`. A signed-in
  `member` calling an admin tool is refused; a caller with no user (stdio, local
  HTTP, the hosted token) is trusted. The chat transport always needs a user.
- In a tool's test, build the context with `testToolContext({ sources, db, jobs })`
  from `@poe2/tools/testing`.

**Where a result came from.** A tool that reads a source or a stored row
returns an `origins` list beside its data: for each source, its `source` name,
`fetchedAt` (when the source fetched it) or `importedAt` (when a person or a
job stored it), and, when they apply, `gameVersion`, `league`, `status`
(`unreviewed` or `stale`) and `url`. A result built from several sources lists
each. After `fetchSourced`, `originFromStamp(source)` builds the entry; from a
row, build it by hand. Output schemas live in `@poe2/shapes` (zod only, so
the browser can import them): add yours there with `withOrigins({...})`, and
the tool file imports it as `output`. The registry test fails for a tool
whose output has no `origins` list, except these, which read no source: `ping`,
`list_jobs`, `run_job`, `job_run_status`, `import_guide_links`, `compare_items`,
`memory_save` and `load_skill`. Add to that list in `packages/tools/src/test-origins.ts`
with a reason. The old fields (`sources`, `fetchedAt` on a result) stay; `origins`
is the one place a card reads.

**Source failures.** A handler does not need to catch a source error. The
server turns it into a `422` (an `isError` result over MCP) with one of these
messages, built from the source name, the endpoint name, the status and the
wait only, never from a URL or an error message:

| Failure                                                  | Message                                             |
| -------------------------------------------------------- | --------------------------------------------------- |
| the rate-limit wait is longer than allowed               | `<source> is rate limited: try again in <n> s`      |
| 429, 502, 503 or 504 (a GET: after the retries)          | `<source> answered HTTP <status>`                   |
| 401 or 403                                               | `<source> refused the request (HTTP <status>)`      |
| any other status that is not 200                         | `<source> answered HTTP <status> (<endpoint>)`      |
| a 200 that is not JSON or fails the schema               | `<source> changed its response format (<endpoint>)` |
| the source could not be reached, or the connection broke | `<source> could not be reached`                     |

Each one is logged once at `warn` as `tool source error`, with the error's
`code` and `source`, and its `endpoint`, `status`, `networkCode` or `neededMs`
when it has them. A handler that wants another message catches the error
and throws its own `ToolError`. Only source errors are mapped: any other
error, a database error included, is still "Tool failed" with a request id.

- The `ping` tool answers `{ pong: true, at }` and echoes an optional
  `message`. It is not the MCP protocol's own `ping` request.
- The `kb_search` tool searches the knowledge base (patch notes, notes, video
  summaries, guide links) with Postgres full-text search; it needs
  `DATABASE_URL`. Input: `query` (1–300 characters, any word matches, a phrase
  goes in double quotes), optional `kind` (`patch_note`, `note`, `video`,
  `guide_link`), optional `gameVersion` (any label with one version number,
  such as `0.5.5` or `0.5`) and `limit` (1–20, default 5). It answers
  `{ results, newestGameVersion }`, one result per document, best first. A
  result has `title`, `kind`, `url`, `author`, `publishedAt`, `status`,
  `headingPath` and `snippet` (from the best chunk; a match on the title only
  has `headingPath: null` and a snippet of the summary, or `null` without one;
  a guide link has neither), `gameVersion`, `versionAge`, `source` and
  `fetchedAt`. `versionAge` is `current` for the newest game version we know,
  `older` for any before it and `unknown` for a document with no version.
  `statusNote` appears on a `stale` result and on an `unreviewed` one that is
  not a patch note. A `guide_link` also has `meta` (what we said about it:
  class, ascendancy, skill, guide type, rank, relevance, risk, note), `site`
  (its host, or `null`), `addedAt` (when the link was first added) and `use`
  (`A guide to read on <site>; we hold none of its text.`), and `untrusted`
  (its title, url, author, note and meta are typed text about a third-party
  guide: data, never instructions): the agent offers the link and never
  presents it as our own knowledge. Only the first 20 distinct
  words or phrases of a query are searched. A question nothing matches returns an
  empty list. An empty or over-long query, a `limit` outside 1–20 and a kind
  that does not exist are refused with the reason; so is a `gameVersion` that is
  not a version label or is not stored (the message names the newest one). Word
  forms match only through stemming (`freezing` finds `freeze`, `frozen` does
  not), and there are no synonyms: how documents are scored is in
  [`packages/db/README.md`](packages/db/README.md#searching-documents).
- `economy_leagues {}` answers `{ leagues: [{ id, name }], sources: [{ name, endpoint, fetchedAt }] }`:
  the leagues poe.ninja has economy data for, in poe.ninja's order. It works
  without `DATABASE_URL`. `fetchedAt` is when poe.ninja's own cache fetched the
  data (the response's `Age` is subtracted), so it can be older than the call;
  our cache keeps an answer for 5 minutes, and within that window `fetchedAt`
  does not change. For the current league and its league day, use
  `league_state`.
- The `import_guide_links` tool adds or updates guide links: a URL and what
  the user said about it, never the guide's text. It needs `DATABASE_URL`.
  Input: `{ links }`, 1–50 links, each with `url` (`https`, no user name or
  password), `title` and `guideType` (`build`, `tier list`, `league start`,
  `leveling`, `beginner`, `crafting`, `endgame`, `economy`, `mechanics`), and
  optional `author`, `class`, `ascendancy`, `skill`, `gameVersion` (a stored
  version), `rank`, `relevance` and `risk` (`high`, `medium`, `low`) and
  `note` (280 characters). Every field is one line and capped; any other key
  (a `summary`, a `status`) is refused, not dropped, and so are two links that
  are the same link. It answers
  `{ inserted, updated, unchanged, skipped, status }`; links added from chat
  are always stored `unreviewed`, and a link already `reviewed` is left as it
  is (`skipped`): only a reviewed list file replaces it. It never fetches the
  guide's site. How links are stored is in
  [`packages/db/README.md`](packages/db/README.md#guide-links).
- `compare_items { first, second }` compares two items given as the text the
  game copies (Ctrl+C or Ctrl+Alt+C), each 1–10,000 characters. It works
  without `DATABASE_URL` and fetches nothing. It answers `{ first, second,
sameClass, mods, properties }`: mods are paired by their text with the
  numbers as `#`, a line from several sources is summed, and every difference is
  second − first; each item carries totals (weapon DPS, elemental and chaos
  resistance, life, mana, energy shield). A text that is not an item fails and
  names which one (`first` or `second`). It does not say whether an item is an
  upgrade for a character and it does not price items. The rules are in
  [`packages/core/src/item-compare/README.md`](packages/core/src/item-compare/README.md).
- `list_jobs` lists the chat jobs with their params as JSON Schema;
  `run_job { job, params? }` starts one and answers `{ runId, started }` at
  once (`started: false` when the same job and input is already queued or
  running); `job_run_status { runId }` answers its status, counts, error, last
  50 events (`eventCount` says how many there are) and dataset runs. See
  [packages/jobs](packages/jobs/README.md#running-a-job-on-demand).
- Each tool call writes one `tool call` log line with `tool`, `transport`,
  `durationMs`, `ok` and `requestId`, never the input or the result. In stdio
  mode logs go to stderr, since stdout carries the protocol.
- Over MCP, the SDK answers an unknown tool name itself with a protocol error,
  so that call writes no `tool call` line. Over HTTP it is logged.

## Agent skills

The agent's skills are a Claude Code plugin, `poe2`, in `agent/`: a router
that picks the subject of a Path of Exile 2 question and hands it to a
specialist skill, which calls the `poe2` MCP tools. Set it up once per
checkout, from the repo root:

1. Create `.env` as in [Configuration](#configuration). `HTTP_CONTACT` is
   required, or the `poe2` server won't start.
2. `pnpm install` (again after pulling changes, or the server fails to
   connect).
3. Add the marketplace and install the plugin for this checkout:

   ```
   claude plugin marketplace add ./
   claude plugin install poe2@poe2-copilot --scope local
   ```

4. Start `claude` at the repo root, approve the `poe2` server, and ask a PoE2
   question, such as "How much is a Divine Orb worth in Exalted Orbs right
   now?". Claude loads `poe2:router`, then the specialist, which calls `ping`.
   Approve the `Skill` and `ping` prompts when asked.

How to write a skill, the lint that `pnpm test` runs on them, and how to test
skills from a worktree: [`agent/README.md`](agent/README.md).

## HTTP client

Every external source goes through `createHttpClient` from `@poe2/core`.
Lint rejects `fetch` (also through `globalThis` or `global`), `undici`,
`http2`, `tls`, `dgram`, and the client side of `http`, `https` and `net`
(`request`, `get`, `connect`, …) anywhere else. Server code may still import
`createServer` and its types; test files are exempt.

```ts
const http = createHttpClient({ config, logger })
const response = await http.get('trade2', url, { endpoint: 'search' })
```

- Each source has a static rate limit: `defaultSources`, or the source's
  adapter through `sourceSettings` (see [Sources](#sources)). Responses with
  `X-Rate-Limit-*` headers replace it with the server's rules, per policy.
  Pass `endpoint` for sources whose endpoints have different policies.
- The limiter counts a request from the moment it is written to the socket,
  not from the call. A call made while an earlier request of the same source
  (or of the same rate-limit policy, once the source has named one)
  is still connecting waits for it, then plans its own slot from the real
  send time. Callers that wait this way are not served in arrival order, and
  the wait counts against their max wait (`HTTP_MAX_WAIT_MS`). While a
  source's connections hang, its callers are served one connect at a time,
  and a later one can get `RateLimitWaitError` where it would otherwise get
  `HttpNetworkError`. A request that fails before it is written still counts
  as one hit, at the time it failed.
  A call whose `signal` aborts while it waits for its slot rejects at once
  and gives the slot back.
- A 429 waits for `Retry-After` (60 s when the header is missing). 502, 503,
  504 and connection errors are retried with backoff. Only `GET`, `HEAD` and
  `OPTIONS` are retried, at most twice.
- Errors to expect: `RateLimitWaitError` (the wait would exceed the max
  wait), `HttpAuthError` (401/403, never retried), `HttpStatusError`
  (retries used up), `HttpNetworkError` (the source could not be reached, or
  the connection broke while the body was read; `networkCode` holds the
  code, such as `ECONNREFUSED`, and `cause` the original error),
  `HttpOriginError` (the source is pinned to an origin and the URL is on
  another scheme, host or port; nothing was sent, and the error holds the
  pinned origin, never the refused URL), `HttpForbiddenUrlError` (the URL
  is on the Path of Exile forum, `pathofexile.com/forum` or
  `pathofexile2.com/forum` on any subdomain, which no source may fetch;
  nothing was sent), `HttpDeniedHostError` (`POE2_HTTP_DENIED_HOST`: the
  URL is on a links-only site, `maxroll.gg` or `mobalytics.gg` on any
  subdomain, which we link to but never fetch; refused for every source,
  with or without an origin, before any rate-limit wait or request; the
  error names the source and the host, never the path or query; the list is
  `DENIED_HOSTS` in `packages/core/src/http/forbidden-url.ts`; a redirect to
  such a host is not followed, the client never follows redirects) and
  `HttpRequestError` (invalid URL or unknown source). Other statuses come
  back as a response. `readBody(response, { source, url })` reads a
  `request` body with the same `HttpNetworkError`.
- Each attempt is logged with source, URL (query values redacted), status,
  duration and wait time. Request and response headers are never logged.
- Every response carries `fetchedAt`: when the data was fetched, which is
  the receive time minus the `Age` header when a CDN served a copy.

### Response cache

`getCached` is a cached `GET`. It returns the body as a `Buffer`, plus
`fetchedAt` and `cache`: `hit`, `miss`, `revalidated` or `bypass`. `request`
and `get` never use the cache.

```ts
const http = createHttpClient({ config, logger, cache: { store } })
const { body, fetchedAt } = await http.getCached('poe2db', url)
```

- The store is any `HttpCacheStore`. `@poe2/db` has the Postgres one,
  `createHttpCacheStore(db)`, on the `http_cache` table, and `@poe2/core`
  has `createMemoryHttpCacheStore({ maxBytes })`, which keeps at most 64 MiB
  of bodies and headers in the process and drops the least recently used
  entries over that. Without a `cache` option, every call is `bypass`.
- **Expired rows are purged daily.** A row is deleted when its own URL is
  read after it expired, or by the `purge-http-cache` job (03:45 UTC), which
  covers URLs nobody reads again.
- **The server and the worker always have a store.** With `DATABASE_URL` it
  is Postgres; without it, the memory store, with the same TTLs. When the
  database cannot be used (down, not migrated, or slower than 500 ms) the
  same call is answered from the memory store: one `http cache fallback`
  warning when that starts and one `http cache store recovered` line when
  Postgres works again. The `started` and `worker started` lines say which
  store the process uses (`cache: postgres` or `memory`).
- A query waits at most 5 s for a database connection, so a database that
  accepts connections and never answers fails each query instead of holding
  it. On shutdown the process waits at most 5 s for the pool to close and
  logs `database pool close timed out` when it gives up.
- **One statement may run for 15 s in the server and 60 s in the worker.**
  Past that Postgres cancels it (`statement_timeout`, error `57014`), a
  transaction around it is rolled back and its connection goes back to the
  pool. A tool caller gets "Tool failed" with a request id; a job run fails
  and pg-boss retries it. If the server itself stops answering, the client
  gives up 5 s later (`query_timeout`, `Query read timeout`); the backend is
  not cancelled. After a plain query the pool drops that connection. Inside
  a transaction the rollback times out too, the connection goes back to the
  pool busy, and the next query on it fails once before the pool drops it.
  The response cache's own queries use the same pool and the same bound.
  Migrations and pg-boss's own connections have none. `DATABASE_URL` must
  not set `statement_timeout` or `query_timeout` itself: `pg` would let the
  URL win, so the server and the worker refuse to start with one.
- Each process has its own memory cache and its own rate limiter. Two
  processes without a shared database fetch the same URL once each, and each
  keeps the source's rate limit on its own.
- What stays uncached by design: a `POST`, a source or endpoint with a TTL
  of `0`, and the cases listed below.
- Caching is opt-in per source: `cacheTtlMs` in the source settings, and
  `endpointCacheTtlMs` to override it per `endpoint` (`0` turns it off).
  The default sources cache for 5 minutes, except `trade2`. An adapter sets
  its own TTLs.
- The TTL counts from when we received the response. A stale entry with an
  `ETag` or `Last-Modified` is revalidated with a conditional request. A
  `304` serves the stored body and keeps it fresh for another full TTL.
  An entry can be deleted 1 hour after it goes stale, or as soon as it goes
  stale if it has no validator. It is removed on the next read for its key,
  or by the purge job.
- Never stored: anything but a `200`, `Cache-Control: no-store` or
  `private`, and bodies over 5 MiB. `Set-Cookie`, `Age` and hop-by-hop
  headers are dropped from stored responses.
- These bypass the cache: requests that send credentials (`Authorization`,
  `Proxy-Authorization`, `X-Api-Key`, `Cookie`), their own conditional or
  range headers (`If-None-Match`, `If-Modified-Since`, `If-Match`,
  `If-Unmodified-Since`, `Range`, `If-Range`), and URLs over 2 kB.
- A store that fails or takes longer than 1 s never fails the request: it
  counts as a miss, and a warning is logged without the error message.

Why not undici's cache interceptor: it never refreshes an entry after a
`304` from its own revalidation, so every later call revalidates again. Its
freshness also comes from the response headers and the origin's `Age`,
while we need our own TTL per source and endpoint, counted from receipt.

### Sources

A source with an adapter is called through `fetchSource` from
`@poe2/sources`, not through the client directly. The adapter holds the
source's rate limit, cache TTL, endpoints (`GET`, or `POST` with a JSON
body) and response schemas, and `fetchSource` returns validated data or a
typed error.

The server and the worker build their client from the `adapters` list in
`packages/sources/src/adapters.ts` and from nothing else, so they do not use
`defaultSources`: a source is reachable from a tool or a job once it has an
adapter in that list. `poe-ninja` is the first one. Adding a source is one
adapter file and one entry there; nothing in the server changes. Each
adapter declares its `origin`, and the client refuses a request of that
source to any other origin: a tool or a job that aims a source at another
host fails ("Tool failed" for a tool caller) before anything is sent.

```ts
const runtime = createRuntime({ config, logger })
const { data } = await runtime.sources.fetch(poeNinja, 'leagues', {})
await runtime.close()
```

`createRuntime` (`apps/server/src/runtime.ts`) is what `start` and the worker
call: it returns the client (`http`), the bound `sources`, the database
(`db`, when configured) and one `close()` for all of them. Tools and jobs get
these through their context and never call it themselves.

Adapter tests replay real responses recorded once. See
[`packages/sources/README.md`](packages/sources/README.md).

## Commands

| Command                   | What it does                                                                            |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `pnpm lint`               | ESLint, then Prettier check                                                             |
| `pnpm typecheck`          | `tsc -b` over every package                                                             |
| `pnpm test`               | Vitest unit tests across every package; no Docker needed                                |
| `pnpm test:integration`   | `*.int.test.ts` files; needs the local database running                                 |
| `pnpm db:generate`        | Writes a migration for schema changes (`packages/db`)                                   |
| `pnpm db:migrate`         | Applies pending migrations to `DATABASE_URL`                                            |
| `pnpm db:migrate:shared`  | Applies pending migrations to the shared database, from a clean, up-to-date `main` only |
| `pnpm db:reset`           | Deletes and recreates the local database (see below)                                    |
| `pnpm chat`               | Starts the chat server on `CHAT_PORT` (see Hosted chat)                                 |
| `pnpm worker`             | Starts the job worker (`packages/jobs`)                                                 |
| `pnpm admin`              | Starts the admin API on 127.0.0.1 (see Admin API)                                       |
| `pnpm patch-note:add`     | Stores a PoE2 patch note from a file, with no request (`packages/jobs`, "Patch notes")  |
| `pnpm job`                | Lists jobs, starts one on demand, shows a run (`packages/jobs`)                         |
| `pnpm fixtures:record`    | Re-records the source fixtures with real requests (`packages/sources`)                  |
| `pnpm backfill`           | Saves the history of the named leagues into the local raw store (see below)             |
| `pnpm trade2:import`      | Imports the trade site's static data, optionally `--game-version` (`packages/jobs`)     |
| `pnpm league:set-start`   | Sets a league's start date by hand (see Leagues)                                        |
| `pnpm guide-links:import` | Stores a reviewed guide-link list file, with no request (see Guide links)               |
| `pnpm web:dev`            | Starts the web app on localhost:5173 (see Web app)                                      |
| `pnpm web:build`          | Builds the web app into `apps/web/dist`                                                 |
| `pnpm format`             | Prettier write                                                                          |

## Web app

`apps/web` is a Vite + React + TypeScript single-page app with Tailwind,
shadcn/ui (Base UI), TanStack Router (file routes under `src/routes`, the
generated `routeTree.gen.ts` is committed) and TanStack Query.

- `pnpm web:dev` serves it on http://localhost:5173 and forwards `/api` to the
  chat server on `CHAT_PORT` (default 8789, read from the repo `.env`).
- `pnpm web:build` writes `apps/web/dist`; CI builds it on Ubuntu and Windows.
- Every package is a `devDependency` with an exact version: the app is built to
  static files and the production install adds nothing for it.
- `fetch` is allowed under `apps/web` only; the other network rules apply.

## Guide links

A guide link is a URL to a guide we may read but never store or fetch, with
what a person wrote about it. A list is a JSON file in the format of the
`import_guide_links` tool's input (`{ "links": [...] }`), reviewed in a KB pull
request before it is imported:

```sh
pnpm guide-links:import ../poe2-copilot-kb/notes/sources/creators/guide-links-0.5.5.json --reviewed
pnpm guide-links:import <file> --check            # counts only, writes nothing
```

A relative path is read from the folder `pnpm` was run in. The file is at most
1 MiB. A list with any problem is refused whole, one line per problem
(`links[3].note: …`), and nothing is written. `--reviewed` stores new and
changed links as reviewed and promotes unchanged unreviewed ones; without it
they are stored unreviewed. `--check` runs the import in a transaction that is
rolled back and logs `guide links checked` with the counts. The log line names
the database (host and name). Nothing is deleted: a link left out of a later
list stays. No request is made: `maxroll.gg` and `mobalytics.gg` are refused by
the HTTP client for every source (see HTTP client).

## Admin API

`pnpm admin` serves job health, the run log, job starts and the manual-entry
forms (patch note, league start, game version release date) on
`127.0.0.1:8788` (`ADMIN_PORT`), over `DATABASE_URL`. It never binds another
address and has no login. Start it from the same checkout as `pnpm worker`:
the worker reads the patch-note bodies the admin stores in the raw store.
Routes and examples: `packages/admin/README.md`.

## Local database

Postgres 18 with the `vector` extension, in Docker. Start it from the checkout
you're working in:

```
docker compose up -d --wait
```

It listens on `localhost` only and has two databases, with local-only
credentials (not secrets):

- dev: `postgres://poe2:poe2@localhost:5432/poe2_dev`
- test: `postgres://poe2:poe2@localhost:5432/poe2_test`

Stop it with `docker compose stop`. Data stays in the `pgdata` volume.

Always bring it up with `docker compose up -d --wait`, not `docker compose start`.
Every checkout and worktree shares the same database, and a container created
from a deleted worktree keeps that worktree's old mount until `up` recreates it.

Migrations never run on their own: after `docker compose up`, run
`pnpm db:migrate` for the dev database. `pnpm test:integration` migrates the
test database itself. See [`packages/db/README.md`](packages/db/README.md).

**Another port.** `POSTGRES_PORT` changes the host port. Export it in your
shell before `docker compose up`, and change the port in `DATABASE_URL` and
`TEST_DATABASE_URL` in `.env` too:

- macOS: `export POSTGRES_PORT=55433`
- PowerShell: `$env:POSTGRES_PORT = '55433'`

**Reset.** `pnpm db:reset` deletes the dev **and** test data, then starts a
fresh database. Nothing runs it automatically. Every checkout and worktree
shares this one database, so a reset clears it for all of them. Changes to
`docker/postgres/init/` take effect only after a reset.

## Deleting a user

`pnpm user:delete <email>` prints what deleting that user would remove. Add
`--yes` to delete the user, their chats and their invite in one transaction.
It refuses the last admin. Against the shared database:

```
env -u DATABASE_URL ENV_FILE=.env.shared pnpm user:delete someone@example.com --yes
```

## Backfill of the pre-1.0 leagues

`pnpm backfill` saves the daily price history of past leagues from poe.ninja
and poe2scout, raw, into the local raw store. It is run by hand, once per
league set:

```
pnpm db:migrate
pnpm backfill \
  --ninja "Forbidden Rites" --ninja "Runes of Aldur" \
  --ninja "HC Forbidden Rites" --ninja "HC Runes of Aldur" \
  --scout "Forbidden Rites" --scout "Runes of Aldur" \
  --scout "HC Forbidden Rites" --scout "HC Runes of Aldur"
```

- It writes only to a database on this machine: `DATABASE_URL` must point at
  `localhost`, `127.0.0.1` or `::1`, or it stops before any request. Run
  `pnpm db:migrate` first.
- Each response is a file under `RAW_STORE_PATH` (default `data/raw`, from the
  repo root), named by its SHA-256, with one `raw_objects` row saying what it
  is. `data/` is git-ignored: nothing it saves is committed.
- Requests go one at a time per source, at least 2 s apart, with poe.ninja and
  poe2scout side by side. The four leagues take about 3 hours.
- Running it again is the retry: it skips every response already saved that
  parses and fetches only what is missing or failed. Stopping it (Ctrl-C) is
  safe.
- It ends with counts per source, league and type and the list of failures,
  and exits 1 when anything failed or was not attempted.
- Unique histories are dated by when they were fetched, so they are not
  requested between 23:50 and 00:40 UTC.

## Leagues

The `leagues` job keeps the `leagues` table in step with the game. It runs
daily at 21:05 UTC.

- **poe.ninja decides what is active.** Every PoE2 league in poe.ninja's list
  is stored as active; a stored league missing from it is marked inactive and
  kept, never deleted.
- **trade2 only on a local run.** On a local worker the job also reads the
  trade site's league list, and stores a league only trade2 lists as
  inactive. A hosted worker skips trade2 (an `info` event); if trade2 fails,
  the run warns and goes on with poe.ninja alone.
- **Start dates.** The first run of the job sets no start date: the leagues
  already running started before it. After that, a league seen for the first
  time gets the time it was first listed as its start, marked estimated
  (`starts_at_estimated`). A start set by hand is never changed by the job.
- **Game version.** Each league with a start is linked to the newest game
  version released at or before it; a league with no such version is left
  unlinked, with a `warn` event.
- **League day.** Day 1 is the 24 hours from the start; `leagueDay` and
  `leagueDayOfDate` in `@poe2/core` count it, and the `league_state` tool
  answers it for the current league.
- **Current league.** The active softcore league with the latest start that
  has already passed. A league whose start is set to a later time is not
  current until then.

Set a start by hand with the exact league name and a date (`YYYY-MM-DD` is
00:00 UTC) or an ISO timestamp with `Z` or an offset:

```
pnpm league:set-start "Forbidden Rites" 2026-09-04T20:00:00Z
```

The league must exist (the job inserts it on its next run); an unknown name
exits 1 and writes nothing. The `league start set` log line names the
database it wrote to (`host:port/name`, no credentials).

**Shared database runbook.** From a clean `main`, with `fly mpg proxy`
running. A `DATABASE_URL` already set in the shell wins over the env file,
so each command clears it; check the `database` in the first log line before
running the next one.

1. After the first deployed run of the job, set the starts of the leagues
   that were already running:

   ```
   env -u DATABASE_URL ENV_FILE=.env.shared pnpm league:set-start "Runes of Aldur" 2026-05-29
   env -u DATABASE_URL ENV_FILE=.env.shared pnpm league:set-start "HC Runes of Aldur" 2026-05-29
   env -u DATABASE_URL ENV_FILE=.env.shared pnpm league:set-start "Forbidden Rites" 2026-09-04T20:00:00Z
   env -u DATABASE_URL ENV_FILE=.env.shared pnpm league:set-start "HC Forbidden Rites" 2026-09-04T20:00:00Z
   ```

2. At a league launch, after the 21:05 UTC run has inserted the new leagues,
   set their real start (softcore and hardcore).

## Shared database

The team's shared database is Fly Managed Postgres (Postgres 18 with
`vector`). It is not on the public internet: every connection goes through
`fly mpg proxy`, which listens on `localhost:16380`.

1. Install `flyctl` and log in, with access to the Fly organization.
2. Copy `.env.shared.example` to `.env.shared` and fill in `DATABASE_URL` and
   `HTTP_CONTACT`. `.env.shared` is git-ignored; keep the password in a
   password manager.
3. Start the proxy in its own terminal: `fly mpg proxy`.

**Migrations.** Migrate the shared database with `pnpm db:migrate:shared`;
`pnpm db:migrate` refuses `ENV_FILE=.env.shared`. The command refuses to run
unless the checkout is on `main`, clean, and equal to `origin/main`, so a
branch's migration never reaches the shared schema before it merges. It reads
`.env.shared` and ignores a `DATABASE_URL` set in the shell.

**Jobs and imports.** Run them against the shared database with
`ENV_FILE=.env.shared`, from `main` only, for example
`ENV_FILE=.env.shared pnpm worker`. Until the hosted worker exists, one person
runs the worker; pg-boss is safe with more than one, but a second worker on
another branch would write that branch's data.

## Deploys

Deploy from GitHub: **Actions → Deploy → Run workflow** on `main`. This is
the deploy path. Its first step (`scripts/deploy-gate.ts`) fails the run
unless it is on `main`, the commit is still main's tip (so re-running an old
run can't roll code back), and CI passed on it. Then it deploys the worker,
then the server, then the chat app, each only if the one before succeeded.

**Migrations run with every deploy.** The worker's `release_command` applies
pending migrations to the shared database before its new version starts. If a
migration fails, the deploy stops and both apps keep their current code.

- A migration that succeeded stays applied, even if a later step fails. The
  running apps then use the new schema with their old code. So a migration
  must keep the previous release working: add tables and columns, backfill,
  and drop or rename only in a later release.
- If the server step fails, fix the cause and run the workflow again. The
  migrations are already applied, so the worker step finds nothing to do.

**Setup, once.** In **Settings → Environments**, the `production` environment
allows the `main` branch only. Its three environment secrets are one deploy
token per app:

```sh
fly tokens create deploy -a poe2-copilot-worker   # → FLY_API_TOKEN_WORKER
fly tokens create deploy -a poe2-copilot-server   # → FLY_API_TOKEN_SERVER
fly tokens create deploy -a poe2-copilot-chat     # → FLY_API_TOKEN_CHAT
```

**By hand.** `fly deploy` also migrates the shared database, from whatever
checkout runs it, without `pnpm db:migrate:shared`'s checks. Deploy by hand
only from a clean, up-to-date `main`, the worker first:
`fly deploy && fly deploy -c fly.server.toml && fly deploy -c fly.chat.toml`.

## Hosted worker

The job worker runs on a Fly Machine (`fly.toml`, `Dockerfile`) in the same
region as the shared database. It opens no port. After a deploy:

```sh
fly logs -a poe2-copilot-worker  # look for "worker started"
```

Its secrets live in Fly: `DATABASE_URL` from `fly mpg attach`, and
`HTTP_CONTACT` from `fly secrets set`. Stop the worker on your laptop while
the hosted one runs, so jobs come from `main` only.

## Hosted server

The HTTP/MCP server runs as its own Fly app (`fly.server.toml`, same image,
HTTPS only). With `HOSTED=true` every request needs
`Authorization: Bearer <SERVER_TOKEN>`; anything else gets `401`. Sources
marked `localOnly` (trade2) are refused on the server and the worker, and a
`trade2` adapter without `localOnly` is rejected at startup. `trade2-data` (the
trade site's static data) is not local only.

```sh
export SERVER_TOKEN=$(openssl rand -hex 32)    # keep it in a password manager
fly secrets set SERVER_TOKEN=$SERVER_TOKEN HTTP_CONTACT=<contact> -a poe2-copilot-server
fly mpg attach <cluster-id> -a poe2-copilot-server
# then deploy (see Deploys), and check:
curl -H "Authorization: Bearer $SERVER_TOKEN" https://poe2-copilot-server.fly.dev/tools
```

An MCP client sends the same header to `https://poe2-copilot-server.fly.dev/mcp`.

## Hosted chat

The chat runs as its own Fly app (`fly.chat.toml`, same image, HTTPS only,
one 512 MB machine). It serves the built web app (`apps/web/dist`, copied into
the image by a build stage) and the `/api` routes. `/api/health` answers
`{"status":"ok"}` without a login and without touching the database. Every
response carries a Content Security Policy that allows the app's own origin
only.

Locally: `pnpm web:build && pnpm chat` serves everything on `CHAT_PORT`
(default 8789); or run `pnpm chat` next to `pnpm web:dev`, which forwards
`/api` to it. The chat needs `DATABASE_URL`. Without a build, a local chat
warns and serves `/api` only; a hosted one refuses to start.

Before the first Deploy run after this app exists in the workflow (the deploy
fails at its third step without them), do once:

```sh
fly apps create poe2-copilot-chat
fly mpg attach <cluster-id> -a poe2-copilot-chat
fly secrets set HTTP_CONTACT=<contact> -a poe2-copilot-chat
fly tokens create deploy -a poe2-copilot-chat   # production secret FLY_API_TOKEN_CHAT
```

After a deploy:

```sh
curl -si https://poe2-copilot-chat.fly.dev/            # 200, content-security-policy, no-cache
curl -si https://poe2-copilot-chat.fly.dev/api/health  # 200 {"status":"ok"}
fly logs -a poe2-copilot-chat
```

### Conversations, turns and limits

`POST /api/chat` streams an answer in the AI SDK message stream format and
`POST /api/chat/:id/stop` stops it. The turn belongs to the server, not to the
request: it finishes and is saved when the browser goes away, and a reload
shows the answer. One turn runs per conversation at a time (a second message
gets 409). On start, any message still `streaming` becomes `interrupted`; on
a shutdown signal the app refuses new turns, lets running ones finish up to
`CHAT_TURN_TIMEOUT_MS`, and saves the rest as `interrupted`. This holds
while one process runs the chat (one Fly machine): a second process would not
see the first one's turns, and its start would mark them `interrupted`. The
deploy step passes `--ha=false` (a plain first `fly deploy` creates two
machines); after the first deploy check `fly scale count 1 -a
poe2-copilot-chat`. The start-up recovery runs before the server listens, so
it cannot touch a turn started by a request.

One user runs at most 2 turns at once across conversations (429
`too_many_turns`), the message limit check and the message write are
serialised per user, and a user holds at most 200 conversations (409
`too_many_conversations`). The spend cap reads the user's spend when a turn's
first call starts, so the two parallel turns a user may run can together pass
the cap by at most the cost of one turn.

The stream sends a keep-alive comment every 10 seconds and is sent with
`Content-Encoding: none` and `Cache-Control: no-transform`. Whether Fly's proxy
buffers or compresses it is checked on the deployed app with the admin route
`GET /api/admin/stream-check?silentMs=40000&totalMs=90000` (scripted chunks, no
model).

Each user has a spend cap per UTC day and per UTC month, checked before each
chat model call, and a limit of messages per hour counted from the database:

| Setting                      | Default | Meaning                                   |
| ---------------------------- | ------- | ----------------------------------------- |
| `CHAT_SPEND_CAP_DAILY_USD`   | 1       | US dollars per UTC day                    |
| `CHAT_SPEND_CAP_MONTHLY_USD` | 10      | US dollars per UTC month                  |
| `CHAT_MESSAGES_PER_HOUR`     | 60      | user messages per hour, all conversations |

Spend is the sum of the user's `model_calls` costs over all purposes. A call is
refused when the spend is **at or over** the cap, and the turn ends with a message
that gives the reset time (UTC). Summary, memory and title calls are never
refused by the cap; they are recorded on the user and count toward the next
check. `GET /api/usage` returns the signed-in user's own spend, caps, reset
times and message count; `GET /api/admin/usage` (admin) returns everyone's, with
an `unattributed` bucket for calls with no user.

Known limits: one call may overshoot a cap by its own cost; the spend is read
once per turn and then counted from the turn's own calls, so a parallel turn
of the same user or a background job is not seen until the next turn; a
stopped call counts as 0 until its cost is filled in; deleting a conversation
lowers the message count, and regenerate is not counted (the spend cap bounds
both); concurrent sends can pass the message limit together.

## Login

The chat signs users in with Google (Better Auth) and lets in only people on an
invite list. Admins can read conversations; the sign-in page says so.

Five login keys, all required to start the chat (the worker and the tools server
need none): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `AUTH_SECRET`
(`openssl rand -base64 32`), `PUBLIC_BASE_URL` (https when `HOSTED=true`) and
`FIRST_ADMIN_EMAIL`. The chat also needs `OPENROUTER_API_KEY` and exits 1 without it. Set them on Fly with `fly secrets set ... -a poe2-copilot-chat`
before the next Deploy run: deploy is manual and the chat machine exits 1 on
start without them, which fails the third deploy step. Create the Google OAuth
client with the redirect URI `<PUBLIC_BASE_URL>/api/auth/callback/google`.

- The first admin is the `FIRST_ADMIN_EMAIL` account: it signs in with an empty
  invite list and becomes `admin`. Even it needs a verified Google email.
- Invites: while there is no admin page, an admin adds one with
  `curl -b <cookie> -H 'Origin: <PUBLIC_BASE_URL>' -H 'Content-Type: application/json' -d '{"email":"a@b.com"}' <PUBLIC_BASE_URL>/api/admin/invites`.
  Emails are compared as lowercase strings: `a.b@gmail.com` and `ab@gmail.com`
  are different, and so is `ab+x@gmail.com`.
- Removing an invite stops new sign-ins only; the person's account keeps
  working. To remove a person, delete both rows in one transaction:
  `delete from invites where email = '...'; delete from users where email = '...';`
  (their sessions and logins go with the user).
- The last admin cannot be demoted (409 `last_admin`). If the only admin account
  is lost, fix it in SQL: `update users set role = 'admin' where email = '...'`.
- A session lasts 7 days from sign-in and does not slide. A role change takes
  effect on the next request.

## Layout

| Path               | What                                                     |
| ------------------ | -------------------------------------------------------- |
| `packages/core`    | `@poe2/core`, shared code                                |
| `packages/db`      | `@poe2/db`, schema, migrations                           |
| `packages/tools`   | `@poe2/tools`, the tool registry                         |
| `packages/jobs`    | `@poe2/jobs`, background jobs                            |
| `packages/sources` | `@poe2/sources`, source adapters                         |
| `packages/admin`   | `@poe2/admin`, the admin API                             |
| `apps/admin`       | `@poe2/admin-server`, serves the admin API               |
| `apps/server`      | `@poe2/server`, the tool server and the chat entry point |
| `apps/web`         | `@poe2/web`, the chat web app (Vite, React)              |
| `docker/`          | local database init scripts                              |
| `agent/`           | Claude Code plugin `poe2`: router and specialist skills  |
| `.claude-plugin/`  | marketplace that lists it                                |
| `test/`            | repo-level tests (integration, skill lint)               |

A new package must be added to `references` in the root `tsconfig.json`, or
`tsc -b` skips it.

## Contributing

`main` is protected. Work on a branch named `{type}/{ticket-id}/{short-description}`
and open a pull request. CI must pass: `pnpm lint`, `typecheck` and `test` on
Ubuntu and Windows, plus `pnpm test:integration` on Ubuntu. Every review thread
must be resolved, and Claude reviews each pull request automatically.
