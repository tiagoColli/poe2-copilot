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
  `src/schema/index.ts`. One exception: `http_cache`, which holds a cache
  rather than records.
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

## Versioned reference tables

Game data (mods, uniques, base items) changes with each game version. A
**snapshot** is every row of one table for one game version. Each version's
snapshot is kept, so old builds can still be read against the data they were
made with.

```ts
import { versionedRefTable } from './versioned-ref-table.ts'

export const refMods = versionedRefTable('ref_mods', ['modId'])
```

`versionedRefTable(name, keys)` makes a table with `id`, `game_version_id`
(a foreign key to `game_versions`), one `text not null` column per key,
`data jsonb not null` and the timestamps, unique on `game_version_id` plus
the keys. Keys are always text; every other field goes inside `data`. It
throws `ReferenceDataError` for no keys, two keys with the same column name, or
a key whose column name is one of the fixed columns.

```ts
import { importVersion, latestForVersion, refMods } from '@poe2/db'

await importVersion(db, refMods, '0.4.0', rows)
const mods = await latestForVersion(db, refMods, '0.5.0')
```

- **`importVersion(db, table, version, rows, { allowEmpty? })`** makes the
  version's snapshot equal `rows` in one transaction: it inserts new keys,
  updates rows whose `data` changed and deletes keys missing from `rows`. It
  returns `{ upserted, deleted }`. Importing the same rows again changes
  nothing, not even `updated_at`. It refuses an empty `rows` unless
  `allowEmpty: true` (which deletes the snapshot), and refuses duplicate keys
  or a key that is not a string, before any query. Only one import of a
  (table, version) runs at a time; others wait. Rows are written in chunks, so
  any number of rows works. Only the key columns and `data` of each row are
  written. Every error is a `ReferenceDataError`: an unknown version, a bad
  input, or a failed write, whose message names the chunk and whose `cause` is
  the Postgres error (it never carries the rows).
- **`latestForVersion(db, table, version)`** returns the snapshot of the
  newest version, by `released_at`, at or before `version` that has rows in
  this table, ordered by key. It returns `[]` when there is none, and throws
  `ReferenceDataError` for an unknown version. A snapshot emptied with
  `allowEmpty` has no rows, so the version falls back to the older snapshot.

`game_versions` and `leagues` are filled by `upsertGameVersion(db, { version,
releasedAt })` and `upsertLeague(db, { name, realm, active, startsAt?, endsAt?,
gameVersion? })`, from the importers, never from a list in code or a
migration. Sending a known version with another `releasedAt` updates it.
`upsertLeague` keeps a stored field you leave out; `null` clears it.

Postgres binds at most 65,535 parameters per statement. For bulk writes over
imported data, chunk the rows, and pass a list of keys as one array parameter
with `sql.param(keys)` (a plain array inside `` sql`…` `` becomes one parameter
per element). Match a key list with `not in (select * from unnest(…))`, not
`<> all(…)`, which is slow on large lists under a generic plan.

## HTTP cache

`http_cache` holds the HTTP client's response cache (`getCached` in
`@poe2/core`). Rows are short-lived copies: one per source, method and URL.
A row can be deleted at most 1 hour after it goes stale; it is removed on the
next read for its key, or by `purgeExpiredHttpCache`. Nothing reads them as
history.

```ts
import { createHttpCacheStore, purgeExpiredHttpCache } from '@poe2/db'

const http = createHttpClient({
  config,
  logger,
  cache: { store: createHttpCacheStore(db) },
})
await purgeExpiredHttpCache(db) // returns the number of rows deleted
```

A read already deletes its own expired row. `purgeExpiredHttpCache` removes
the rest and is meant for a scheduled job.

## Raw store

The raw store keeps every file an importer downloads, exactly as received,
forever. Each file is stored once under its SHA-256 hash. `raw_objects` holds
the metadata only: hash, source, dataset, label, size, content type, when it
was first and last stored, and where the bytes are.

```ts
import { createFileBlobBackend, resolveRawStoreRoot } from '@poe2/core'
import { createRawStore, rawStoreUsage } from '@poe2/db'
import { rawRegistry } from '@poe2/sources'

const store = createRawStore({
  db,
  backend: createFileBlobBackend(resolveRawStoreRoot(config.RAW_STORE_PATH)),
  registry: rawRegistry,
})
const hash = await store.put('poe-ninja', 'leagues', null, bytes, {
  contentType: 'application/json',
})
const same = await store.sameAsLast('poe-ninja', 'leagues', hash)
const again = await store.get(hash)
```

- **Layout.** The file backend writes `<RAW_STORE_PATH>/sha256/<aa>/<hash>`,
  where `<aa>` is the first two characters of the hash. `RAW_STORE_PATH`
  defaults to `data/raw`, and a relative path starts at the repo root.
  `location` in the row is relative (`file:sha256/<aa>/<hash>`), so it holds
  no machine path. Other backends implement `BlobBackend` and must pass
  `@poe2/core/raw-blob-contract`, which includes refusing bytes that don't
  hash to the given hash (`assertBytesHashTo`).
- **Inputs.** `label` is `null` or 1–512 characters, `contentType` 1–255
  characters, neither with a control character. A bad value throws before
  anything is hashed or written.
- **One copy.** Putting the same bytes again writes no new file. The row for
  (hash, source, dataset, label) is updated in place, and a `null` label
  counts as one label. The same bytes from another source, dataset or label
  get their own row.
- **`get`** reads the file and checks that its bytes hash to the name. A
  missing file throws `RawObjectMissingError`, a changed one
  `RawObjectCorruptError`. The next `put` of the same bytes repairs either.
  Any other file-system failure throws `RawObjectIoError`, which names the
  relative location and the fs code (`EACCES`), never the store folder.
  `get` never queries `raw_objects`: the hash is the key.
- **`sameAsLast`** compares with the last **put** for (source, dataset), not
  the last successful import. Whether a run found "no change" is the ingest
  wrapper's call, from the hash of the last successful run.
- **Registering a dataset.** `put` refuses a (source, kind) pair that is not
  registered. The kind is the text before the first `:` of the dataset
  (`exchange-details:Dawn:currency:divine` → `exchange-details`). Register
  pairs in `packages/sources/src/raw-datasets.ts`: every adapter endpoint is
  registered through `adapterDatasets`; add any other kind there in the change
  that starts storing it. Video transcripts, guide-site text and forum pages
  are never registered. A test fails when a registered pair has a known
  video or guide source (`vendor`, `youtube`, `maxroll`, `mobalytics`) or a
  kind naming transcripts, captions, subtitles, guides, forums, threads,
  comments or pastes, in any case. It checks names only: a new kind that
  stores such text under another name is caught in review, not by the test.
- **Size.** `rawStoreUsage(db)` counts the distinct hashes recorded in
  `raw_objects` and their bytes, and sets `over` once the bytes reach
  `RAW_STORE_ALARM_BYTES` (5 GiB, half of the free object-storage tier). It
  reads rows, not the folder: a file with no row, or a `.tmp` left by a
  crash, is not counted.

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
