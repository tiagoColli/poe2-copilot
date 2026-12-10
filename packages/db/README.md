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

## Reference data

Game data (mods, base items, uniques, stat texts) is **current only**: each
`ref_*` table holds the data of the latest export an importer read, and a new
import replaces it. No table keeps older game versions; the export's label
goes to the import's run log and to `game_versions`.

```ts
import { refTable } from './ref-table.ts'

export const refMods = refTable('ref_mods', ['modId'])
export const refUniques = refTable('ref_uniques', ['name', 'visualId'])
```

`refTable(name, keys)` makes a table with `id`, one `text not null` column per
key, `data jsonb not null` (the source's record as it came, or a string) and
the timestamps, with one unique constraint over the keys. Keys are always
text; every other field stays inside `data`. It throws `ReferenceDataError`
for no keys, two keys with the same column name, or a key whose column name is
one of the fixed columns (`id`, `data`, `created_at`, `updated_at`).

The RePoE tables, one per dataset, with their keys:

| Table                     | Keys                                                         |
| ------------------------- | ------------------------------------------------------------ |
| `ref_item_classes`        | `item_class_id`                                              |
| `ref_base_items`          | `base_id`                                                    |
| `ref_mods`                | `mod_id`                                                     |
| `ref_mods_by_base`        | `item_class_name`, `tag_set` (one row per class and tag set) |
| `ref_stat_value_handlers` | `handler`                                                    |
| `ref_stat_translations`   | `stat_ids` (the entry's stat ids joined with `,`)            |
| `ref_stats_by_file`       | `template`                                                   |
| `ref_uniques`             | `name`, `visual_id` (one name can have several art variants) |
| `ref_flavour`             | `flavour_id` (`data` is the text)                            |
| `ref_skill_gems`          | `gem_id`                                                     |
| `ref_ascendancies`        | `ascendancy_id`                                              |
| `ref_augments`            | `augment_id`                                                 |
| `ref_keywords`            | `keyword_id`                                                 |
| `ref_tag_details`         | `tag`                                                        |

The trade site's static data (`trade2-data` source), one table per dataset:

| Table               | Keys                                                                      |
| ------------------- | ------------------------------------------------------------------------- |
| `ref_trade_stats`   | `stat_id`, `text` (one stat id can have several texts)                    |
| `ref_trade_items`   | `type`, `name`, `disc` (`name` and `disc` are `''` when an item has none) |
| `ref_trade_static`  | `static_id` (currency and the like; the `sep` rows are left out)          |
| `ref_trade_filters` | `filter_id`                                                               |

The passive tree (`tree-export` source, job `refresh-tree`):

| Table            | Keys                                                               |
| ---------------- | ------------------------------------------------------------------ |
| `ref_tree_nodes` | `node_id` (the export's node key: the skill hash, or `root`)       |
| `ref_tree_edges` | `from_id`, `to_id` (as strings; an edge to a missing node is kept) |

```ts
import { importCurrent, refMods } from '@poe2/db'

const { upserted, deleted } = await importCurrent(db, refMods, rows)
```

**`importCurrent(db, table, rows, { allowEmpty? })`** makes the table hold
exactly `rows`, in one transaction:

- It inserts new keys, updates rows whose `data` changed and deletes keys
  missing from `rows`, and returns `{ upserted, deleted }`. A row whose `data`
  is the same JSON (key order and `1` versus `1.0` don't count) is not
  written, so importing the same rows again returns `{ 0, 0 }` and leaves
  `updated_at` alone.
- Before any query it refuses an empty `rows` (unless `allowEmpty: true`,
  which empties the table), a key that is not a string and a key repeated in
  the input. These errors have no `cause`.
- Only one import of a table runs at a time: it holds the advisory lock
  `hashtextextended('ref:' || <table>, 0)` until it commits, and others wait.
  Imports of different tables don't block each other.
- Rows are written 1,000 at a time and the delete sends one array per key
  column, so any number of rows works. Only the key columns and `data` of a
  row are written.
- A failed database step rolls everything back and throws a
  `ReferenceDataError` naming the table and the step (the chunk, the delete),
  whose `cause` is the Postgres error. It never carries the rows.

### Trade site data

```ts
import { tradeStats, tradeItems, tradeStatic, tradeFilters } from '@poe2/db'

const stats = await tradeStats(db)
```

`tradeStats`, `tradeItems`, `tradeStatic` and `tradeFilters` return every
current row of their table, ordered by the key columns, as
`{ <key columns>, group, entry }`. The tables hold no game version: the version
is only the label of the run that wrote them. An empty table gives `[]`.

A row's `data` is `{ group, entry }`: the group the trade site listed the entry
in (`{ id, label? }`; for filters `{ id, title?, hidden }`) and the entry exactly
as the site sent it, unknown fields kept. The group is stored because it can
differ from the entry (a rune stat is listed under `rune` but its `type` is
`augment`). The types are `TradeRowData`, `TradeStatEntry`, `TradeItemEntry`,
`TradeStaticEntry` and `TradeFilterEntry`; the importer builds its rows with
them, so the writer and these readers cannot drift apart.

### Passive tree

```ts
import {
  treeNode,
  treeNodesByName,
  treeNeighbours,
  treeDataVersion,
} from '@poe2/db'

const node = await treeNode(db, '18684')
const notables = await treeNodesByName(db, 'Her Final Bite')
```

A node is a `TreeNode`: `{ nodeId, name, searchName, stats, kind, flags,
ascendancyId, ascendancyName, record }`. `kind` is one of `TREE_NODE_KINDS`
(`@poe2/core`), `flags` lists every `is…` flag that is `true`, `stats` are the
lines as published (markup such as `[Rage]` kept), `searchName` is the name
without markup, and `record` is the export's node untouched. A row missing a
field reads as `''`, `[]`, `'normal'` or `null`.

- **`treeNode(db, id)`**: the node, or `undefined`.
- **`treeNodesByName(db, name)`**: nodes whose `searchName` equals the name
  without markup, ignoring case. A partial or empty name matches nothing.
- **`treeNeighbours(db, id)`**: the nodes at the other end of every edge of the
  node, in either direction, once each; `undefined` for an unknown node. Ids
  with no node are left out; a self loop lists the node itself.
- Lists are in id order by bytes (`collate "C"`), so `"100"` comes before
  `"20"`.
- **`treeDataVersion(db)`**: `{ treeVersion, gameVersion, newestKnown, behind }`
  from the label of the last successful `REFRESH_TREE` run and the
  `game_versions` known now, so a tool can say "tree data is from 0.5.2".
  `undefined` before the first success. The lag is worked out when read, never
  stored.

### Mods on a base

```ts
import { modsForBase } from '@poe2/db'

const result = await modsForBase(db, 'Metadata/Items/Rings/FourRing1', {
  log: logger,
})
```

**`modsForBase(db, baseId, { log })`** lists the mods that can roll on a base,
in 4 key lookups: the base, its item class (for the class name), the
`ref_mods_by_base` row of that class and the base's tag set, and the mods it
names. It returns `undefined` for an unknown base, otherwise `{ baseId,
itemClassId, itemClassName, tagSet, mods, missingModIds, problem? }`. Each mod
is `{ modId, generationType, group, requiredLevel, tier, tierCount, tied, mod }`
(`mod` is the `ref_mods` record).

- **Tiers follow PoE2:** tier 1 is the **lowest** required level in its
  group (the reverse of PoE1), and `tierCount` says how many levels the group
  has, so show "tier 8 of 8". Mods at the same level share a tier and are
  marked `tied`; the data has no order between them.
- `prefix` and `suffix` mods get tiers. `corrupted` mods (Vaal Orb) are
  listed with `tier: null`. `unique` and logbook mods are left out: they do
  not roll on a normal base.
- A mod the set names but `ref_mods` lacks is left out, listed in
  `missingModIds` and logged once as a warning; the others keep their tiers.
- A base whose class or `mods_by_base` row is missing gives `mods: []` and a
  `problem`, logged as a warning.

### Stat bridge

`stat_bridge` links the two stat id spaces: RePoE stat translation rows
(`ref_stat_translations`, keyed by their stat ids joined by commas, the ids the
build coach and the mods use) and trade2 stat ids (`ref_trade_stats`,
`explicit.stat_3299347043`, the ids a trade search filters on). It is derived
data, built only from those two tables and the stats of `ref_mods`, never
from a list in code. Each row is either:

- a **link**: `tradeStatId`, `tradeGroup`, `repoeStatIds`, the `method` that
  found it, both texts (`tradeTexts`, `repoeText`); or
- an **unmatched** stat on one side, with its text and a `reason`
  (`no-match` or `ambiguous-text`); the other side is null.

**The rule** (`buildStatBridge` in `@poe2/core`), for each trade2 stat id, in
order:

1. `listed`: the RePoE rows whose `trade_stats` list this exact id. RePoE
   lists ids per text line, so one id can link to several rows (`# to Spirit`
   links to `local_spirit`, `base_spirit` and `base_spirit_from_equipment`);
   all are kept, none is picked.
2. `hash`: no row lists it, but rows list the same id after its group prefix
   in another group (`sanctum.stat_3376488707` through
   `explicit.stat_3376488707`). An option after `|` is part of the id:
   `stat_3831171903|9` and `stat_3831171903|7` are two keystones.
3. `text`: neither; one of its texts equals a RePoE variant's text with markup
   shown as its display text and each value as `#` (the template `renderMod`
   fills), that template belongs to exactly one row, and no other trade id of
   the same group has that text.

Anything else is unmatched: `ambiguous-text` when the text fits several rows
or several ids share it, `no-match` otherwise. No word is removed to make a
text fit (`Bonded: # to maximum Mana` and `# to Armour (Local)` stay
unmatched). On the RePoE side, every row a mod's stat resolves to (the row
`renderMod` uses) that no trade id links to is listed unmatched with its
template; a mod stat with no translation row has no text and is only counted.

**Rebuild.** `rebuildStatBridge(db)` runs at the end of both imports
(`refresh-reference` and `trade2-reference`, so `pnpm trade2:import` too), as
their child run `stat_bridge`, labelled like the import. It takes its lock
before reading, so two imports finishing together rebuild one after the other
and the second reads both. Rows that did not change are not written; a
changed row counts as one deleted and one inserted. With no stat translations
or no trade stats yet it writes nothing and the child run warns
(`stat bridge not rebuilt: no-trade-stats`). The child run's event carries the
report: per trade2 group `{ ids, matched, unmatched, listed, hash, text, rate }`
(`rate` = matched / ids, also printed in the event message), and
for RePoE the rows used by mods, matched, unmatched, the stats with no text and
a split per mod domain. `statBridgeReport(db)` gives the per-group counts and
the RePoE unmatched count from the table at any time.

```ts
import { bridgedMods } from '@poe2/db'

const result = await bridgedMods(
  db,
  {
    tradeStatId: 'explicit.stat_3299347043',
    values: [120],
    base: { name: 'Rusted Cuirass' },
  },
  { log: logger },
)
```

**`bridgedMods(db, { tradeStatId, values?, base? }, { log })`** takes what a
parsed item's mod gives (the trade2 stat id, the numbers of its text in order,
and the base when known, as an id or an exact item base name) and returns
`{ tradeStatId, status, reason, tradeTexts, stats, base, mods, valueCheck, problem? }`.
`status` is `matched`, `unmatched` (with the row's reason) or `unknown` (not
in the bridge). `stats` are the linked RePoE rows. With a base, `mods` are the
`modsForBase` mods that carry one of those stats, each with its tier,
`statIds`, its `ranges` in the trade text's units (the variant whose template
equals the trade text, so a `reduced` stat is negative, as trade2 writes it)
and `fit`. With `values`, mods whose range cannot hold them are dropped; tier
ranges can touch, so a value can keep two tiers, and a mod linked through
several rows is kept when one of them fits. Bounds are rounded as the game
shows them. `fit` is null when no variant matches the trade text; such a mod
is kept, and `valueCheck` is `partly` (`checked` when every mod returned was
compared, `none` without values). Without a base, or with a base name that several item
bases share, `mods` is empty (with a `problem` for the name).

`game_versions` is filled by `ensureGameVersion` and `setGameVersion` (see
[Game versions](#game-versions)), and `leagues` by `upsertLeague(db, { name,
realm, active, startsAt?, endsAt?, gameVersion? })`, from the importers, never
from a list in code or a migration. `upsertLeague` keeps a stored field you
leave out; `null` clears it.

Postgres binds at most 65,535 parameters per statement. For bulk writes over
imported data, chunk the rows, and pass a list of keys as one array parameter
with `sql.param(keys)` (a plain array inside `` sql`…` `` becomes one parameter
per element). Match a key list with `not in (select * from unnest(…))`, not
`<> all(…)`, which is slow on large lists under a generic plan.

## Game versions

Every source names versions its own way. `parseGameVersion(label)` in
`@poe2/core` is the one rule that turns a label into the stored
`major.minor.patch`. It finds exactly one version number in the label, so
words around it are fine, and reads each part as a number (`0.05.5` is
`0.5.5`, `1.0` is `1.0.0`). The kind says what the label was:

| Label                                             | Version                   | Kind          |
| ------------------------------------------------- | ------------------------- | ------------- |
| `0.5.5`, `0.5.5 Patch Notes`, `1.0`               | `0.5.5`, `0.5.5`, `1.0.0` | `release`     |
| `0.5.5h Patch Notes`                              | `0.5.5`                   | `letter`      |
| `0.5.5.10`, `PoE2 version 0.5.5.10`               | `0.5.5`                   | `build`       |
| `0.5.5 Hotfix 10`, `0.4.0 Hotfix`, `0.5.5-hotfix` | `0.5.5`, `0.4.0`, `0.5.5` | `hotfix`      |
| `0.5.3 Restart`, `0.5.4e Maintenance`             | `0.5.3`, `0.5.4`          | `maintenance` |

A label with no version number, two of them, or a fourth number and a letter
together throws `GameVersionLabelError`. `compareGameVersions(a, b)` orders
versions part by part as numbers (`0.10.0` is after `0.9.0`); compare versions
with it, never as text.

Each row's `released_at` is **estimated** (`released_at_estimated = true`: a
fetch time, a tag date) or **confirmed** (a patch note's date, or set by
hand). Every "latest" query orders by `released_at`, so the dates always keep
the version order: a higher version has a later date.

- **`ensureGameVersion(db, label, { releasedAt, estimated, log })`** is for
  importers. A missing version is created (`created`). An estimate for a
  stored version changes nothing (`unchanged`). A confirmed date from a
  `release` label replaces an estimated one (`confirmed`); any other kind may
  not confirm a date and throws `ReferenceDataError` before any query. A
  confirmed date is never changed by an importer: the call returns `unchanged`
  and logs a `warn` when its date differs.
- **`newestGameVersion(db)`** returns the row with the latest `released_at`.
  With no row it throws `NoGameVersionError` (a `ReferenceDataError` without a
  `cause`) whose message points at `pnpm game-version:set`.
- **`setGameVersion(db, label, releasedAt, log)`** is for a person. The label
  must be a `release`. It creates the version or sets its date, confirmed,
  and may change a date that is already confirmed (`updated`).

Both take a transaction-level advisory lock on `game_versions`, so two
importers naming the same version at once write one row. The order guard:

- An estimated date that lands on or past a neighbour is moved to 1 ms inside
  the gap, and a `warn` line logs `requestedAt`, `storedAt` and the neighbour.
  An estimate never moves another row.
- A confirmed date wins over estimates: estimated neighbours on the wrong side
  move to 1 ms below (or above) it, in version order, each logged with
  `confirmedBy`. A confirmed neighbour on the wrong side, or no free
  millisecond, refuses the date with a `ReferenceDataError` that names both
  versions.

To fix a wrong date, set the right one by hand:

```
pnpm game-version:set <label> <date>
pnpm game-version:set 1.0 2026-12-11T19:00:00Z
```

The date is `YYYY-MM-DD` (00:00 UTC) or an ISO timestamp with `Z` or an
offset. The command uses `DATABASE_URL`, logs the version, date and outcome,
and exits 1 with the reason on stderr.

## Knowledge documents

`docs` holds one row per document: a patch note, a KB note, a video or a guide
link. `doc_chunks` holds its sections, split by heading, and `doc_mentions`
links a chunk to a reference row (filled later). Both full-text columns
(`docs.search` over title and summary, `doc_chunks.search` over heading path
and text) are generated from the row's `language`: `en` uses the `english`
config, `pt` uses `portuguese`, anything else or none uses `simple`. The
title and heading path weigh `A`, the summary and text `B`.

**`upsertDoc(db, input)`** writes one document, keyed by `source` +
`sourceKey`, and returns `{ doc, outcome, chunksWritten }` with outcome
`inserted`, `updated` or `unchanged`.

- `body` (or `summary` when there is no body) is Markdown with ATX headings
  (`#`, `##`). The caller strips front matter and turns any bold-only section
  lines into headings first. Each heading starts a chunk whose path is its
  headings joined with `>` (`Skill Gems > Ice Nova`); empty sections are
  dropped.
- `language` is the language of the stored text: `pt-BR` is stored as `pt`;
  a value that is not a language code throws `DocStoreError` before any query.
- `gameVersion` is a stored version (`0.5.5`), not a source label: an
  importer passes `(await ensureGameVersion(...)).gameVersion.version`. An
  unknown version, or a label such as `0.5.5.10`, throws `DocStoreError`.
- "Changed" is a hash over kind, title, url, author, language, game version,
  `publishedAt`, body, summary and `meta` as JSON stores it (key order
  ignored; a `Date` counts as its ISO string). `source`,
  `sourceKey`, `fetchedAt` and `status` are not part of it.
- Unchanged content writes nothing: `updated_at`, `fetched_at` and `status`
  stay. Changed content updates the row and sets `status` to the value passed,
  or `unreviewed`.
- On a change the stored chunks are compared with the new ones; they are kept
  when equal (a title-only change) and replaced otherwise, which also drops
  their mentions. An unchanged document keeps its stored chunks, so a later
  change to `splitMarkdown` ships with its own step that re-chunks every
  document.

**`deleteMissingDocs(db, source, keepKeys, { allowEmpty? })`** deletes the
source's documents whose key is not in `keepKeys` (one array parameter, any
length), with their chunks. An empty list throws unless `allowEmpty: true`.

The database refuses a `guide_link` with a body or a summary
(`docs_guide_link_no_text`) and a `video` with a body (`docs_video_no_body`):
a video is stored with its summary only.

### Guide links

A guide link is a link to a guide we may read but never store: its URL and
what a person typed about it, never its text. Lists are parsed by
`parseGuideLinkList` (`@poe2/core`) and stored by
**`importGuideLinks(db, list, { status, now?, keepReviewed? })`**, which returns
`{ inserted, updated, unchanged, promoted, skipped, links }` (`links` holds each URL
with its outcome).

- Source `guide-links` (`GUIDE_LINK_SOURCE`), kind `guide_link`, key
  `guideLinkKey(url)`: `https://`, the host in lower case without trailing
  dots or a leading `www.`, the port when not the default, the path without a
  trailing `/` (the root stays `/`) and the query; no fragment. So
  `https://www.example.com/a/` and `https://example.com/a` are one link, and
  a list that holds both is refused.
- Columns: `title`, `url` (parsed: host lowercased and in punycode, spaces percent-encoded, no fragment), `author`,
  `language` `en`, the game version (canonical, `1.0` is `1.0.0`; an unknown
  version refuses the whole list with `GuideLinkImportError` naming the link),
  `published_at` null, no body, no summary.
- `meta`: `site` (the host without `www.`) and each optional field that was
  given (`class`, `ascendancy`, `skill`, `guideType`, `rank`, `relevance`,
  `risk`, `note`); an absent field is left out, never `null`. Every string is
  one line, trimmed and capped (`GUIDE_LINK_CAPS`: note 280, title 200, URL
  2,048 once percent-encoded, with a host of at most 253). One line means no
  control, format or invisible character: line and paragraph separators,
  bidi overrides, zero-width characters (the joiner too, so emoji sequences
  built with it are refused), byte order marks, soft hyphens and lone
  surrogates are refused, so a link's `meta` stays under 2,000
  characters. `guideType` is one of `GUIDE_TYPES`; `relevance` and `risk` are
  `high`, `medium` or `low`.
- `fetched_at` is the date the link was first added: a later import keeps it.
- One transaction: every link is written or none is. Nothing is deleted; a
  link left out of a later list stays.
- Status: a new or changed link gets the status passed (`unreviewed` from
  chat, `reviewed` from a reviewed list file). With `reviewed`, an unchanged
  link still `unreviewed` is promoted to `reviewed`; a `stale` one stays
  stale. With `unreviewed`, an unchanged reviewed link stays reviewed.
- `keepReviewed` (the `import_guide_links` tool): a link already marked
  `reviewed` is left as it is and counted `skipped` (its version is still checked), so a chat cannot
  overwrite reviewed metadata; only a reviewed list file replaces it.

### Searching documents

**`searchDocs(db, { query, kind?, gameVersion?, limit })`** returns
`{ results, newestGameVersion }`: one result per document, best first.
`newestGameVersion` is `null` when no version is stored, and is set even when
nothing matches.

- **Matching.** Any word matches. Text inside double quotes is a phrase.
  Nothing else is syntax: `-word`, `OR`, `|` and `&` are plain text, and a
  control character is a space. Postgres lexes each term for the row's
  language config (`english`, `portuguese`, `simple` for any other or none), so
  a stop word that the English config drops still searches Portuguese rows.
  A question with no term (`???`, `""`) returns no results. Only the first
  `MAX_TERMS` (20) distinct terms are searched, which bounds the statement.
- **Score.** `ts_rank(search, query, 1)` on the best chunk and on the document
  (`docs.search`; a `guide_link` also counts every string value of `meta`, at
  any depth, no numbers and no key names, the first `MAX_META_CHARS` (10,000)
  characters of them joined; the top-level keys in `UNSEARCHED_META_KEYS`,
  `relevance`, `risk` and `rank`, are left out, so a question holding `high`
  or `tier` does not match every assessed link). `site` is searched as one
  word: `maxroll.gg` finds a link, `maxroll` alone does not. A document's score is the greater of
  the two. A result carries its best chunk (`headingPath`, `snippet`); a
  document that matched only by title, summary or `meta` has `headingPath: null`.
- **Boosts**, multiplied into the score and never a filter, in `RANKING`
  (`search-docs.ts`): `1 + versionBoost / (1 + versions behind)` for a document
  with a version (`versionBoost` is `0.1`, so the newest gets 1.1 and the one
  before it 1.05), and `trusted` (1.1) for a patch note or a reviewed document
  or `stale` (0.8) for a stale one that is not a patch note.
- **Order.** Score, then `published_at` newest first (no date last), then `id`.
  `limit` applies after grouping by document.
- **Filters.** `kind` keeps one kind. `gameVersion` is a stored `major.minor.patch`
  and leaves out documents with no version; one that is not stored throws
  `UnknownGameVersionError` naming the newest.
- `versionsBehind` is the number of stored versions released after the
  document's, `0` for the newest, `null` for a document with no version.
- A failed search statement (timeout, lost connection) throws
  `SearchFailedError`, whose `cause` is the Postgres error. It never carries
  the statement or the question.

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

## Run log

The run log is two tables:

- `ingest_runs`: one row per pg-boss job, and one child row per dataset the
  job imports (`parent_run_id` set). It holds the trigger (`cron`, `admin`,
  `cli`, `tool`), who started it, the params, the status, the attempt, when it
  started, finished and expires, the counts (`fetched`, `upserted`, `deleted`,
  `skipped`), the source version label, the raw hash, the cost and the error.
  A retry of the same job resumes its row. `source`, `dataset` and `run_key`
  are null or non-empty. `run_key` is the sha256 of what a parameterized
  job works on (a video id, a URL), so two starts of it on different inputs are
  two runs, and the key itself is never stored.
- `ingest_events`: the steps of a run, by time.

Stored statuses are `queued`, `running`, `succeeded`, `failed` and `expired`.
A job started on demand gets a `queued` row (attempt 0) before any worker
takes it; the worker's first attempt takes that row over and sets its
`started_at`. A queued row expires with pg-boss's retention
(`QUEUED_RUN_TTL_SECONDS`, 14 days).
`abandoned` is never stored: a `running` or `queued` run whose `expires_at`
has passed is shown as `abandoned` (its process died, or no worker ever took
it) and counts as a failure in `runHealth`. The queries compute it from the
`now` you pass:

```ts
import { getRun, runHealth, runsBetween } from '@poe2/db'

const now = new Date()
await runHealth(db, { now, job: 'noop' }) // last run, last success, failures in a row
await runsBetween(db, { from, to, now, status: 'failed' }) // newest first
await getRun(db, id, now) // the run, its events and its child runs
await getRun(db, id, now, { eventLimit: 50 }) // only the newest 50 events; eventCount has them all
```

`createRunStore(db)` writes the rows. It stores what it is given and redacts
nothing: pass params, event data, messages and errors through a `Redactor`
from `@poe2/core` first. Unit tests use the memory store from
`@poe2/db/run-store-testing`; both pass the suite in
`@poe2/db/run-store-contract`. `store.queue(run)` writes a `queued` row and
refuses a pg-boss job id that already has one.

`findActiveRun(db, { key, now, bossSchema })` answers "is this job already
queued or running?". It looks at top-level runs with the same source,
dataset and `run_key` (the job name when the job has neither source nor
dataset) that are not `succeeded`, and keeps one that pg-boss still holds
(`created`, `retry` or `active`) or that is `running` and not past
`expires_at`; the newest wins. It joins `<bossSchema>.job`, so pg-boss stays
pinned to a version whose job table has that shape (a test fails when its
`job_state` values change). `isJobLive(db, { name, jobId, bossSchema })` asks
the same of one pg-boss job.

`withClientTransaction(pool, ({ db, executor }) => …)` runs one transaction on
one pooled client, with a Drizzle `db` and a pg-boss `executor` over the same
connection, so a row and a pg-boss job commit or roll back together. A
connection error while the client is held drops the client instead of
crashing the process.

`EVENT_RETENTION_DAYS` (30) is how long events are meant to be kept;
`purgeRunEvents(db, before)` deletes the events older than `before`. Runs are
never deleted.

## User-owned data

The chat tables are `conversations`, `messages`, `tool_calls`, `model_calls` and `message_feedback`. Every one carries a user (on `model_calls` it may be null). Messages are a tree: an edit or a regenerate adds a sibling under the same parent and moves `conversations.current_message_id`; nothing is deleted, and reading follows the current path.

Code reaches these tables only through three entry points, none of them the `@poe2/db` barrel:

- `@poe2/db/chat`: `createUserData(db, user)` builds repositories whose every query carries the user id. `dataForSession(db, session)` is the only way a route gets data: a member gets the user layer, an admin also gets `admin`, nobody gets `system`.
- `@poe2/db/admin`: `createAdminData(db, admin)` reads any user's conversations and throws `ForbiddenError` for anyone but an admin.
- `@poe2/db/system`: `createSystemData(db)` does work that belongs to no user (marking streaming messages interrupted at startup). Only the worker, the chat start file and the jobs may import it.

ESLint enforces this by import path (`chat-data-lint.test.ts` proves it): the schema modules of the owned tables, and their names from `schema/index.ts`, may be imported only inside `packages/db/src/chat/` and `schema/`.

Stored parts are the AI SDK's message parts. `ai` is loaded lazily, inside `chat/parts.ts` only, so a tool that uses the data layer does not load it (about 20 MB). Reasoning parts and `reasoning_details` are not stored. A row whose parts no longer validate is left out of `readPath` and listed in `problems`; a caller must not build a model history from a path that has any.

To add a user-owned table: give it a user column with `on delete cascade` (or `set null` with a reason, as `model_calls` and `invites.invited_by_user_id` do), put its repository in `packages/db/src/chat/`, add its seed to `delete-user.int.test.ts`, an isolation case to `isolation.int.test.ts`, and its schema file and export names to the lint constants in `eslint.config.js`.

### Chat memory

`user_memory` holds one line per row that a user wants the chat to remember (`createUserData(db, user).memory`: `list`, `count`, `add`, `remove`). The text follows `memoryTextSchema` from `@poe2/core` (one line, at most 200 characters, no link or hidden character) and is unique per user. The list is capped by `MEMORY_MAX_ENTRIES` (default 20); entries of an ended league count toward it, and the user frees room on the Memory page. `add` counts and inserts inside one transaction under `pg_advisory_xact_lock(memoryLockKey(userId))`, so two parallel saves cannot pass the limit together; anything else that changes the count takes the same key. Saving a text that is already there returns the existing row and uses no slot.

`conversation_id` and `league_id` are `on delete set null`: memory is kept until the user deletes it, also when the conversation is deleted or purged, or the league row is removed (the entry then reads as general). The user's row goes with the user. `user_memory` is in the kept list of `retention.ts`. `remove` deletes the row and, in the same transaction, blanks the entry's text (`[deleted]`) in the stored copies of it that other tickets add (`memory_reviews.changes`, session blocks); summaries are left.

#### Automatic memory

After `summarize-conversations` has written a summary, the same run reviews it: a cheap model proposes changes to the list from the user's own words, a stronger one (`MODEL_MEMORY_REVIEW`; unset turns the step off) approves, edits or rejects each, and `applyReview` (`createSystemData(db).memoryReviews.apply`) writes the approved ones under the memory lock and the review row in one transaction. `memory_reviews` has one row per (conversation, `covered_until`) with a status (`retry`, `done`, `failed`; three attempts), the changes made and `told_at`. `covered_until` is compared as text in SQL, never through a `Date`. A review reads only user text newer than the previous review's `covered_until`, so an entry the user deleted is not re-added from old messages. `memory.listLoadable(now)` is what a new chat loads (general entries and those of a running league). `memoryReviews.untoldChanges()` and `markTold(ids)` give the next chat what was noted, once. Deleting an entry blanks its text (`[deleted]`) in the `text` and `previousText` of that user's review changes; `memory_reviews` is in the kept list of `retention.ts` and goes with the user.

### Session context

`conversations.session_context` (jsonb, nullable) holds the background block a new chat starts with: `{ version: 1, text, builtOn, league }`, parsed with a zod schema on read. `conversations.setSessionContext(id, value)` writes it only while it is null and returns false when one is already stored or the conversation is not the user's, so a block never changes after the first turn. `summaries.latestExcept(conversationId)` returns the newest summary (by `covered_until`, as text) of another conversation of the same user, or nothing.

The block is data the app writes from stored rows (league and day, the memories a new chat may load, what the last review noted, the last conversation's summary), cut to `CHAT_SESSION_CONTEXT_CHARS` (default 3000): the oldest memories leave first, then the last conversation, never the noted lines. Deleting a memory blanks its text in stored blocks (`[deleted]`), and the retention purge sets `session_context` to null on the rows it keeps (`PURGE_CLEARED_COLUMNS`).

A chat request is laid out as: system prompt, tool list, the block (a leading user message), the compaction summary if any, the stored history, and, when the league day has moved on since the block was built, a one-line update appended to the newest user message at request time (never stored).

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
