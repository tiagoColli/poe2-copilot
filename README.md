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

It serves `http://127.0.0.1:8787` (`HTTP_PORT` changes the port). It listens
on `127.0.0.1` only and has no auth yet, so never expose it.

Run the job worker, a separate process, next to it:

```
pnpm worker
```

It needs `DATABASE_URL`, `HTTP_CONTACT` and a migrated database
(`pnpm db:migrate`).
`JOBS_DISABLED_SCHEDULES` (comma-separated job names) turns off those jobs'
schedules. See [`packages/jobs/README.md`](packages/jobs/README.md).

## Tools and MCP

A tool is a name, a description, a zod input schema and a handler. Every tool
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

- The `ping` tool answers `{ pong: true, at }` and echoes an optional
  `message`. It is not the MCP protocol's own `ping` request.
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
- A 429 waits for `Retry-After` (60 s when the header is missing). 502, 503,
  504 and connection errors are retried with backoff. Only `GET`, `HEAD` and
  `OPTIONS` are retried, at most twice.
- Errors to expect: `RateLimitWaitError` (the wait would exceed the max
  wait), `HttpAuthError` (401/403, never retried), `HttpStatusError`
  (retries used up) and `HttpRequestError` (invalid URL or unknown source).
  Other statuses come back as a response.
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
const { body, fetchedAt } = await http.getCached('ggg', url)
```

- The store is any `HttpCacheStore`. `@poe2/db` has the Postgres one,
  `createHttpCacheStore(db)`, on the `http_cache` table. Without a `cache`
  option, every call is `bypass`.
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
source's rate limit, cache TTL, endpoints and response schemas, and
`fetchSource` returns validated data or a typed error. `poe-ninja` is the
first one; the other sources stay in `defaultSources` until they get an
adapter.

```ts
const http = createHttpClient({
  config,
  logger,
  sources: { ...defaultSources, ...sourceSettings([poeNinja]) },
  cache: { store },
})
const { data } = await fetchSource(http, poeNinja, 'leagues', {})
```

Adapter tests replay real responses recorded once. See
[`packages/sources/README.md`](packages/sources/README.md).

## Commands

| Command                  | What it does                                                                            |
| ------------------------ | --------------------------------------------------------------------------------------- |
| `pnpm lint`              | ESLint, then Prettier check                                                             |
| `pnpm typecheck`         | `tsc -b` over every package                                                             |
| `pnpm test`              | Vitest unit tests across every package; no Docker needed                                |
| `pnpm test:integration`  | `*.int.test.ts` files; needs the local database running                                 |
| `pnpm db:generate`       | Writes a migration for schema changes (`packages/db`)                                   |
| `pnpm db:migrate`        | Applies pending migrations to `DATABASE_URL`                                            |
| `pnpm db:migrate:shared` | Applies pending migrations to the shared database, from a clean, up-to-date `main` only |
| `pnpm db:reset`          | Deletes and recreates the local database (see below)                                    |
| `pnpm worker`            | Starts the job worker (`packages/jobs`)                                                 |
| `pnpm fixtures:record`   | Re-records the source fixtures with real requests (`packages/sources`)                  |
| `pnpm format`            | Prettier write                                                                          |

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

## Hosted worker

The job worker runs on a Fly Machine (`fly.toml`, `Dockerfile`) in the same
region as the shared database. It opens no port. Deploy from a clean,
up-to-date `main`, after `pnpm db:migrate:shared`:

```sh
fly deploy                       # builds the image and replaces the Machine
fly logs -a poe2-copilot-worker  # look for "worker started"
```

Its secrets live in Fly: `DATABASE_URL` from `fly mpg attach`, and
`HTTP_CONTACT` from `fly secrets set`. Stop the worker on your laptop while
the hosted one runs, so jobs come from `main` only.

## Layout

| Path               | What                                                    |
| ------------------ | ------------------------------------------------------- |
| `packages/core`    | `@poe2/core`, shared code                               |
| `packages/db`      | `@poe2/db`, schema, migrations                          |
| `packages/tools`   | `@poe2/tools`, the tool registry                        |
| `packages/jobs`    | `@poe2/jobs`, background jobs                           |
| `packages/sources` | `@poe2/sources`, source adapters                        |
| `apps/server`      | `@poe2/server`, the tool server                         |
| `docker/`          | local database init scripts                             |
| `agent/`           | Claude Code plugin `poe2`: router and specialist skills |
| `.claude-plugin/`  | marketplace that lists it                               |
| `test/`            | repo-level tests (integration, skill lint)              |

A new package must be added to `references` in the root `tsconfig.json`, or
`tsc -b` skips it.

## Contributing

`main` is protected. Work on a branch named `{type}/{ticket-id}/{short-description}`
and open a pull request. CI must pass: `pnpm lint`, `typecheck` and `test` on
Ubuntu and Windows, plus `pnpm test:integration` on Ubuntu. Every review thread
must be resolved, and Claude reviews each pull request automatically.
