# @poe2/db

Postgres access through [Drizzle ORM](https://orm.drizzle.team) on the `pg`
driver. The schema is TypeScript in `src/schema/`; migrations are SQL files
generated from it in `migrations/` and committed.

```ts
import { loadConfig, loadEnvFile } from '@poe2/core'
import { createDb } from '@poe2/db'

loadEnvFile(process.env)
const { db, close } = createDb(loadConfig(process.env).DATABASE_URL)
```

`createDb` throws a `ConfigError` when `DATABASE_URL` is missing. Nothing else
in the code says where the database is. A pool error on an idle connection is
printed to stderr without the URL; pass `onError` to handle it yourself.

## Naming conventions

- **Tables:** snake_case, plural (`price_checks`). Export every table from
  `src/schema/index.ts`.
- **Columns:** camelCase in TypeScript, snake_case in the database. Drizzle
  converts them (`casing: 'snake_case'` in `src/casing.ts`, shared by the client
  and `drizzle.config.ts`), so write `bodyText: text()`, never a column name
  string.
- **Ids:** every table starts with `id: id()`, a `uuid` primary key with
  default `uuidv7()`. Version 7 UUIDs are ordered by creation time, so inserts
  stay index-friendly, and ids can be made anywhere without a sequence.
- **Timestamps:** every table spreads `...timestamps`: `created_at` and
  `updated_at`, both `timestamptz not null default now()`.
- **`updated_at`** is set by Drizzle on every `update()` and on
  `insert … onConflictDoUpdate()`. Raw SQL does **not** touch it: set it
  yourself there.
- **Foreign keys:** `<table_singular>_id` (`league_id`). Leave index and
  constraint names to drizzle-kit.

```ts
import { pgTable, text } from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'

export const notes = pgTable('notes', {
  id: id(),
  bodyText: text().notNull(),
  ...timestamps,
})
```

## Migrations

Migrations run only when you ask. The server never runs them on start.

1. Edit the schema in `src/schema/`.
2. `pnpm db:generate` writes the next SQL file and its snapshot.
3. Read the SQL. Fix the schema and regenerate if it isn't what you meant.
4. Commit the schema, the SQL file and `migrations/meta/` together.
5. `pnpm db:migrate` applies it to the database in `DATABASE_URL`.

`pnpm db:migrate` also installs or upgrades the pg-boss job schema (`pgboss`),
after the Drizzle migrations. It isn't part of `src/schema/`, so the drift
check below ignores it.

For SQL that Drizzle can't express (extensions, functions), run
`pnpm --filter @poe2/db exec drizzle-kit generate --custom --name <what>` and
write the SQL into the empty file.

CI fails when `pnpm db:generate` would change `migrations/`, so a schema change
without its migration doesn't merge.

**Never edit a migration that has been applied.** Add a new one. Locally,
`pnpm db:reset` starts over from an empty database.

**Order.** Migrations apply in journal order, and the migrator **skips,
without an error,** any migration older than the last one applied. So:

- After pulling migrations older than your local ones, run `pnpm db:reset`.
- A branch whose newest migration is older than `main`'s regenerates it before
  merge: delete the branch's migration files and journal entries, rebase,
  `pnpm db:generate`. A test fails when journal entries are out of order or
  don't match the SQL files.

## Tests

Integration tests (`*.int.test.ts`) use the database in `TEST_DATABASE_URL`,
whose name must end in `_test`. `pnpm test:integration` creates it if it is
missing and migrates it before any test runs; that is the only place
migrations run automatically.

Each worktree can use its own test database, so parallel branches don't skip
each other's migrations: set `TEST_DATABASE_URL=…/poe2_<ticket>_test` in that
worktree's `.env`.

Run each test inside `withRollback`, from `@poe2/db/testing`. Everything the
test writes, including tables and nested transactions, is rolled back after:

```ts
import { loadConfig, loadEnvFile } from '@poe2/core'
import { createTestDb, withRollback } from '@poe2/db/testing'

loadEnvFile(process.env)
const { db, close } = createTestDb(loadConfig(process.env))

test('saves a note', async () => {
  await withRollback(db, async tx => {
    await tx.insert(notes).values({ bodyText: 'hi' })
    expect(await tx.select().from(notes)).toHaveLength(1)
  })
})
```

Pass `tx`, not `db`, to the code under test.
