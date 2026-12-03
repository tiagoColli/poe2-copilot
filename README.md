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

## Commands

| Command                 | What it does                                             |
| ----------------------- | -------------------------------------------------------- |
| `pnpm lint`             | ESLint, then Prettier check                              |
| `pnpm typecheck`        | `tsc -b` over every package                              |
| `pnpm test`             | Vitest unit tests across every package; no Docker needed |
| `pnpm test:integration` | `*.int.test.ts` files; needs the local database running  |
| `pnpm db:generate`      | Writes a migration for schema changes (`packages/db`)    |
| `pnpm db:migrate`       | Applies pending migrations to `DATABASE_URL`             |
| `pnpm db:reset`         | Deletes and recreates the local database (see below)     |
| `pnpm format`           | Prettier write                                           |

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

## Layout

| Path            | What                            |
| --------------- | ------------------------------- |
| `packages/core` | `@poe2/core`, shared code       |
| `packages/db`   | `@poe2/db`, schema, migrations  |
| `apps/server`   | `@poe2/server`, the tool server |
| `docker/`       | local database init scripts     |
| `test/`         | repo-level integration tests    |

A new package must be added to `references` in the root `tsconfig.json`, or
`tsc -b` skips it.

## Contributing

`main` is protected. Work on a branch named `{type}/{ticket-id}/{short-description}`
and open a pull request. CI must pass: `pnpm lint`, `typecheck` and `test` on
Ubuntu and Windows, plus `pnpm test:integration` on Ubuntu. Every review thread
must be resolved, and Claude reviews each pull request automatically.
