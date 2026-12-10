# @poe2/jobs

Background jobs on [pg-boss](https://github.com/timgit/pg-boss), stored in the
same Postgres as everything else. pg-boss does the queues, retries, backoff,
expiry and cron. This package adds typed job definitions, a run log row and one
log line per run, and a schedule list declared in code.

## Define a job

```ts
import { poeNinja } from '@poe2/sources'
import { z } from 'zod'
import { defineJob } from './define.ts'

export const refreshLeagues = defineJob({
  name: 'refresh-leagues',
  description: 'Reloads the league list.',
  data: z.object({ force: z.boolean().default(false) }),
  retry: { retryLimit: 5 },
  cron: '15 * * * *',
  source: 'poe-ninja',
  dataset: 'leagues',
  handler: async ({ force }, { logger, signal, sources, db, run }) => {
    const { data } = await sources.fetch(poeNinja, 'leagues', {})
    run.count({ fetched: data.length })
    await run.event('info', 'fetch', 'leagues fetched', { count: data.length })
    // …
  },
})
```

| Field         | What                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `name`        | Lowercase letters, digits and `-`, starting with a letter, at most 63 characters. Unique.                                             |
| `description` | One line on what the job does.                                                                                                        |
| `data`        | zod object schema. `sendJob` checks data against it before sending, and each run parses it again.                                     |
| `retry`       | Optional. Defaults: `retryLimit: 2`, `retryDelay: 1` (seconds), `retryBackoff: true`, `retryDelayMax: null`, `expireInSeconds: 900`.  |
| `cron`        | Optional. A pg-boss cron expression, evaluated in **UTC**. A job with a `cron` must accept `{}` as data, since a schedule sends `{}`. |
| `source`      | Optional. The source the job imports from, stored on its runs (`poe-ninja`, `ggg`, …).                                                |
| `dataset`     | Optional. The dataset the job imports, stored on its runs.                                                                            |
| `chat`        | Optional, `true`. The chat tools (`list_jobs`, `run_job`) can see and start the job. A job with `runLog: false` cannot set it.        |
| `runKey`      | Optional. `data => string`: what one run works on (a video id, a URL hash). Two starts with different keys are two runs.              |
| `runLog`      | Optional. `false` writes no run for the job (for housekeeping like `purge-run-events`); then `source` and `dataset` are refused.      |
| `handler`     | Gets the parsed data and the job context (below). Throw to fail the run; pg-boss retries it, unless the error is a `FinalJobError`.   |

**The job context** is `{ logger, jobId, retryCount, signal, http, sources,
db, rawStore, send, run }`. The worker builds one HTTP client, one database pool
and one raw store at startup,
shares them between all jobs and closes them on shutdown, after the running
jobs have finished or the 30 s stop limit has passed. A job never builds a client or a pool.

- `sources.fetch(adapter, endpoint, params)` calls a source with validation;
  `http` is the client itself, for a call an adapter does not cover (pass
  `signal` to stop it when the job is cancelled).
- `db` is always there: the worker does not start without `DATABASE_URL`.
- `send(job, data, { run, ...sendOptions })` queues another job and resolves to
  its id, or `null` when a singleton rule dropped it. `run: { trigger, by }`
  becomes the sent job's `_run`, so its run records who started it. Only the
  worker has a queue: with `runJobOnce` it rejects `this process has no job
queue`.
- `rawStore.put(source, dataset, label, bytes, { contentType })` keeps the
  bytes a job read (`SourceResult.body`) and returns their hash. The worker
  stores files under `RAW_STORE_PATH` (default `data/raw`, relative to the
  repo root) and indexes them in `raw_objects`; the (source, dataset) pair
  must be registered in `rawRegistry` (`@poe2/sources`). On the Fly worker
  that folder is the machine's own disk and is lost on restart, until the
  R2 backend is wired.
- **One statement may run for 60 s.** Past that Postgres cancels it, the
  run fails with the database error and pg-boss retries the job. There is
  no per-job setting yet, and `set local statement_timeout` does not lift
  the limit: the client stops waiting 5 s after it either way. Split a long
  statement into batches. Never run a session-level `set statement_timeout`:
  it stays on the pooled connection for whoever borrows it next.
- A source error (`SourceSchemaError`, `HttpNetworkError`, …) is **not**
  turned into a `ToolError` as it is for a tool. It fails the run, and pg-boss
  retries the job. Like every error a handler throws, it leaves the runner
  redacted, as an `Error` with only its `name`, `code` and `message`: that is
  what the `job failed` line and pg-boss's job output hold (no stack, cause or
  extra fields).
- **A failure no retry can fix** (the data no longer matches its schema, an
  input the import refuses) is thrown as `FinalJobError` (with the real
  error as `cause`). The run closes `failed` and pg-boss ends the job at
  once, as `deadletter`, without its remaining retries. Any other error is
  retried. Workers are registered with pg-boss's `perJobResults` for this.
- In a job's test, build the context with `testJobContext({ sources, db })`
  from `@poe2/jobs/testing`. Its `http`, `sources`, `db` and `rawStore` fail with
  a clear message until you pass your own. Its `run` writes to a memory store:
  `await ctx.closeRun()` closes the run and returns it with its events.
  `testJobRuntime()` is the same for a test that starts a runner.

## The run log

Every run of a job writes one row in `ingest_runs` (see
[`packages/db/README.md`](../db/README.md)), opened before the handler and
closed after it: `succeeded`, `failed` (the handler threw, or the data failed
its schema) or `expired` (pg-boss gave up on it at `expireInSeconds`, or the
worker stopped before the handler finished). A retry
resumes the same row as the next `attempt`. A run left `running` past its
expiry reads as `abandoned`.

`ctx.run` is what the handler adds to it:

| Call                                             | What                                                                                                                                                                                                                                                                             |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `event(level, step, message, data?)`             | One event (`debug`, `info`, `warn`, `error`). Written in call order; a failed write is logged, never thrown.                                                                                                                                                                     |
| `count({ fetched, upserted, deleted, skipped })` | Adds to the run's counts, written when the run closes. Non-negative integers; a run's total per count stays at most 2,147,483,647.                                                                                                                                               |
| `setLabel(label)`                                | The source's version label (`0.3.1`, a patch name). Last call wins.                                                                                                                                                                                                              |
| `setRawHash(hash)`                               | The hash of the raw data imported. Last call wins.                                                                                                                                                                                                                               |
| `addCost({ key: amount })`                       | Money or tokens spent, summed per key. Written at once and kept across retries. At most 64 keys per run, 64 characters each.                                                                                                                                                     |
| `dataset(name, fn)`                              | Runs `fn(childRun)` as a child run of one dataset, closed with `fn`'s outcome; its counts and cost add to the parent. Rethrows `fn`'s error. **Await it.** A name is 1 to 200 characters and runs once per attempt (a retry resumes it); a child run has no datasets of its own. |
| `protect(text)`                                  | Keeps `text`, and any 32-character run of it, out of every later write of this run.                                                                                                                                                                                              |

**Call `protect` as soon as you hold text you must not store** (a transcript,
a document's body). It does not reach back to what was already written, and a
fragment shorter than 32 characters is not caught. It covers the run log and
the error the job throws; it does **not** cover lines you write with
`ctx.logger`.

**Never put such text in the job's data**: pass an id and load the text in the
handler. The data (without `_run`) is stored as the run's `params` before the
handler starts, so `protect` cannot reach it.

Everything written is redacted first: secret values from the config, keys like
`password` or `token`, URL query values, and long strings are cut (`params`
over 8 KB is stored as its size only). An error is stored as
`{ name, code?, message }`, without its stack.

**Who started a run** comes from the `_run` key of the job's data:
`{ trigger: 'cron' | 'admin' | 'cli' | 'tool', by?: string }` (`by` at most
200 characters, stored redacted). The runner takes
it out before parsing the data, so a job's schema never sees it and may not
declare it. Without `_run` the run is `cron`. A `_run` that isn't valid fails
the run before the handler, with an `invalid _run metadata` event.

`purge-run-events` (daily, 03:30 UTC) deletes events older than 30 days. Runs
are kept.

`purge-http-cache` (daily, 03:45 UTC) deletes expired `http_cache` rows; a row
is otherwise deleted only when its own URL is read again. It keeps its run log,
so it can be started on demand (`pnpm job run purge-http-cache`).

`fill-model-call-costs` (every 10 minutes) fills the cost, tokens and provider of model calls that ended without usage (a stopped answer), from OpenRouter's record of the generation. It looks at calls between one minute and 24 hours old, at most 50 per run, oldest first; a 401 from OpenRouter fails the run. It needs `OPENROUTER_API_KEY` only when there is such a call.

`summarize-conversations` (hourly, at minute 0) writes a short summary of each conversation that has been quiet for `CHAT_SUMMARY_QUIET_MINUTES` (30), has an answer that completed and has no summary covering its newest message of any version. It handles at most `CHAT_SUMMARY_BATCH` (10) conversations per run, oldest first, and starts none after 600 seconds. A conversation that continues is summarised again when it goes quiet again. A summary that fails the digit check twice is not stored (a number the user typed is allowed); a conversation that fails 3 times for the same newest message is left alone until it gets a new message or the worker restarts. The run log holds counts and conversation ids, never message text. Without `OPENROUTER_API_KEY` the run writes one info event and stores nothing.

`purge-conversations` (daily, 04:00 UTC) empties each conversation whose newest message, of any version, is older than `CHAT_RETENTION_DAYS` (30): it deletes the messages, tool calls, ratings and pasted items, clears the conversation's current-message and compaction columns, and sets `archived_at`. The title, `model_calls` (without the message link) and the conversation summary stay. A conversation that could get a summary but has none is left until `CHAT_PURGE_GRACE_DAYS` (14) more days have passed, then purged without one and listed in a warn event. It works in chunks of 100, each one transaction that skips a conversation that got a message meanwhile, and stops between chunks when asked to. The run log holds counts and ids, never text.

The `retry` options are applied to the job's queue on every worker start. An
option you remove goes back to its default.

**Add it to the list.** One file in `src/`, then one entry in the list in
`src/index.ts`:

```ts
export const jobs = createJobList([noop, refreshLeagues])
```

`createJobList` throws on a duplicate or invalid name, so a mistake fails at
import.

**Send it** from code that has a running `PgBoss`:

```ts
await sendJob(boss, refreshLeagues, { force: true })
```

## refresh-reference

Imports the RePoE PoE2 export into the `ref_*` tables (see
[`packages/db/README.md`](../db/README.md#reference-data)). Daily at 06:00 UTC,
source `repoe`.

1. **The index page** runs as the child run `index`. Its bytes go to the raw
   store, its title gives the export's label (`PoE2 version 0.5.5.10`), and
   `ensureGameVersion` records the game version (`0.5.5`) with an estimated
   date: the page's `Last-Modified`. A page with no label, two different ones,
   or one that isn't a version number (`0.5.5.10.`), fails the job before any
   dataset.
2. **Each of the 14 datasets** then runs as its own child run, in a fixed
   order: the file is fetched fresh (never cached), put in the raw store
   **before** it is parsed, parsed, turned into rows and imported with
   `importCurrent`. The child records its counts (`fetched`, `upserted`,
   `deleted`, `skipped`), the label and the file's hash.
3. **No change.** A dataset whose file hash equals the hash of its last
   **successful** child run writes nothing and logs `no change`. It still
   records the hash and the label. A file that failed last time is parsed
   again even when the bytes are the same.
4. **Failures.** A dataset that fails leaves its table as it was; the
   others still import. The job then fails with `refresh-reference failed
for <datasets>`. It is a `FinalJobError` (no retry) only when every
   failure is one a retry cannot fix: a `SourceSchemaError` (drift, an empty
   or truncated file), a `GameVersionLabelError`, or a `ReferenceDataError`
   raised before the database (a missing label, repeated keys). A network
   error, a 5xx or a database error (a `ReferenceDataError` with a `cause`)
   is retried.

Its first step sends `refresh-tree` (below), so the tree is checked daily
through this job's cron. The send is a singleton for an hour; a failed send is
a warning event and the RePoE import still runs.

The hosted worker never runs it or `refresh-tree` (`JOBS_DISABLED` in
`fly.toml`, both names): its disk is wiped on every deploy, so the raw store
would not last there. A job sent to the shared database waits in its queue
until a local worker takes it. Run them on a machine with a lasting
`RAW_STORE_PATH`. To run one now, send it as in [Try it](#try-it), with
`refreshReference` or `refreshTree` in place of `noop`.

## Passive tree

`refresh-tree` imports the passive skill tree from GGG's export repository
(`grindinggear/poe2-skilltree-export`) into `ref_tree_nodes` and
`ref_tree_edges`. It has no schedule; `refresh-reference` sends it daily, and it
can be run alone with `pnpm job run refresh-tree`.

1. The tags list is read and the newest version tag picked (`0.5.2`, `1.0`,
   `1.0.0b`, `1.0.0.1`). A name with anything beside the version (`latest`,
   `1.0.0-beta`, `1.0.0 Hotfix 2`, maintenance labels) is skipped and listed in
   an `info` event. The tag's commit gives the release date, an estimate.
2. `data.json` is read **at that commit**, so the tag can't change the path.
   The bytes go to the raw store before they are parsed.
3. The tag's game version is recorded, and a `warn` event
   `tree data is from 0.5.2; newest known 0.5.5` is written when a newer
   version is known. This happens before the hash check, so it shows even when
   the file did not change.
4. A file whose hash equals that of the last **successful** run writes
   nothing (`no change`). Otherwise nodes and edges are replaced with
   `importCurrent`.

A node row keeps the source record as `record`, next to what we derive:
`name`, `searchName` (no markup), `stats` (as published), `kind`
(`keystone`, `jewel_socket`, `mastery`, `notable`, `ascendancy_start`,
`attribute`, `normal`), `flags` (every `is…` flag that is true) and the
ascendancy. `@poe2/db` reads them with `treeNode`, `treeNodesByName` and
`treeNeighbours`, and `treeDataVersion` says which tag was imported and
whether it is behind (worked out when read, never stored).

To re-record the fixtures, run `pnpm fixtures:record:tree` (GitHub's API allows
60 unauthenticated requests an hour per IP). At 1.0, change `TREE_FIXTURE_TAG`
and `TREE_FIXTURE_SHA` in `packages/sources/src/tree-fixtures.ts` first.

## trade2-reference

Imports the trade site's static data into the `ref_trade_*` tables (see
[`packages/db/README.md`](../db/README.md#reference-data)). Daily at 07:00 UTC,
source `trade2-data`.

1. **The game version** is only a label: the run, its child runs and the raw
   files carry it. The job data `{ "gameVersion": "0.5.6" }` names it and it
   must be a stored `game_versions` row (it may be a version announced but not
   live yet); without it the newest row by `released_at` is used. With no row,
   or an unknown one, the job fails before any request, with nothing written.
2. **Each of the 4 datasets** (`stats`, `items`, `static`, `filters`) runs as its
   own child run, in that order: fetched fresh (never cached), put in the raw
   store **before** it is parsed, turned into rows and imported with
   `importCurrent`. The tables hold no version: an import replaces the current
   data. The `sep` rows of `static` are left out and counted as `skipped`.
3. **No change.** A body equal to the one of the last **successful** child run
   writes nothing and logs `no change`; the hash and the new label are still
   recorded. A body that failed last time is parsed again. The check reads the
   run log, not the table: a table emptied or edited by hand stays that way
   until the site's body changes. To import a dataset again anyway, set
   `raw_hash` to null on its newest `succeeded` child run in `ingest_runs`
   (job `trade2-reference`, that `dataset`), then run the job.
4. **Failures.** A dataset that fails leaves its table as it was; the others
   still import. The job then fails with `trade2-reference failed for
<datasets>`: final (no retry) only when every failure is one a retry cannot
   fix, as in `refresh-reference`. A network error, a block (403) or a database
   error is retried.

By hand, in this process and with the real client (it needs no worker, and may
write to the shared database):

```
pnpm trade2:import
pnpm trade2:import --game-version 0.5.6
```

It prints the result as JSON, `{ "gameVersion": "0.5.6", "datasets": { "stats":
"imported", … } }`, where a dataset is `imported` or `no change`, and exits 1
with the reason on failure.

The hosted worker never runs it (`JOBS_DISABLED` in `fly.toml`), for the same
reason as `refresh-reference`: its raw store would not last.

## Patch notes

GGG posts the PoE2 patch notes as forum threads. We never request the forum
(GGG's terms forbid it, and the HTTP client refuses it); the notes come from
the gggtracker feed or from a person.

**`patch-notes`** (hourly, at minute 17) reads gggtracker's `activity.json`
newest first and stores each note as a `docs` row of kind `patch_note`
(source `poe-forum`, key `thread:<thread id>`), chunked by its headings:

- It reads back to 14 days before the last successful run, or to 2026-05-01
  on the first run, plus 7 more days so it sees a thread's opening post when
  only a reply is in the window. It stops after 200 pages, or when gggtracker
  serves the same cursor twice (it answers an unknown cursor with its newest
  page).
- A note is the opening post (lowest post id) of a thread in a PoE2
  patch-notes forum whose title starts with a version (`0.5.5 Patch Notes`,
  `0.5.5h Patch Notes`, `0.5.5 Hotfix 10`, `Content Update 0.5.0 — …`).
  Replies, PoE1 notes, console forums, `Server Maintenance` and threads opened
  before 2026-05-01 are skipped.
- `<version> Patch Notes` and `Content Update <version>` create or confirm
  that version's release date at the post time. Letter patches, hotfixes,
  restarts and maintenance only link to a version already stored; when it is
  missing the note is stored without one and the run warns. A confirmed date
  that would break version order is refused: the note is still stored and the
  run fails naming the version; fix the date with `pnpm game-version:set`.
- Every page goes to the raw store (`gggtracker` / `activity`). A run that
  finds nothing new writes no `docs` row. A failed page fails the run before
  anything is stored. One attempt per run; the next hour is the retry.

**`pnpm patch-note:add`** stores a note by hand, for one the feed missed or
is too late for:

```
pnpm patch-note:add --url https://www.pathofexile.com/forum/view-thread/<id> \
  --title "0.5.5h Patch Notes" --date 2026-11-17T15:23:33-08:00 --file note.html
```

- `--url` is the thread URL (not a `view-post` URL): the note shares its row
  with the feed's. `--file` is `.html` (as copied from the page) or `.md`, at
  most 1 MB; a relative path starts where you ran `pnpm`.
- `--date` with a time confirms a release date like the feed; a date alone
  (`2026-12-11`) gives an estimated one, which the feed's post time confirms
  later.
- A note the feed already stored is refused unless you pass `--replace`; the
  feed then leaves your text alone, and a later paste of the thread keeps
  that pin. Without `--replace` the feed replaces a pasted note with its own
  text when it sees the thread.
- It runs in this process, against `DATABASE_URL` and the raw store under
  `RAW_STORE_PATH`, with no worker, no queue and no network request. The run
  is logged as job `patch-notes-paste` with trigger `cli`.

**Queued by the admin panel.** `patch-notes-paste` is also in the job list, so
the admin API can queue it after it stores the note body in the raw store. It
is in Fly's `JOBS_DISABLED`: the Fly worker's disk holds no raw store, so only
a local worker takes it. Its run key is a digest of every field (raw hash,
format, thread, host, title, date, date-only, replace), so a corrected title or
date for the same body is its own run. `pnpm job run patch-notes-paste` needs a
raw hash that is already stored; use `pnpm patch-note:add` to paste a file.

## Manual jobs

Two jobs set a date by hand. Both are on demand, in source `manual`, with no
retry, and both take `YYYY-MM-DD` (00:00 UTC) or an ISO time with seconds and
`Z` or an offset (`2026-12-11T19:00:00Z`). Unlike `pnpm game-version:set`, they
refuse a time without seconds (`…T19:00Z`) and a lowercase `t` or `z`.

| Job                | Data                                                                | Run key                          | Does                                                                                            |
| ------------------ | ------------------------------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------- |
| `set-game-version` | `label` (1-100 characters, a release such as `0.5.0`), `releasedAt` | digest of label and the instant  | confirms the version's release date; the run's label is the version; a repeat counts as skipped |
| `set-league-start` | `league` (1-100 characters), `startsAt`                             | digest of league and the instant | sets the league's start and clears its estimate; an unknown league fails the run with its name  |

The run key uses the instant, so `2026-12-11` and `2026-12-11T00:00:00Z` are
the same request.

## Run the worker

```
pnpm worker
```

It needs `DATABASE_URL` and `HTTP_CONTACT` (jobs call external sources
through the HTTP client), like the server. It starts every job in the list and
logs `worker started` and `schedules synced`. Ctrl-C stops it after the
running jobs finish (at most 30 s). `pnpm` doesn't pass `SIGTERM` on to the
worker: a process manager should run `node apps/server/src/worker-main.ts`
directly.

- Each run writes its run log row (above) and one `job run` line with `job`, `jobId`, `retryCount`,
  `durationMs` and `outcome` (`completed` or `failed`), plus an `error` line
  when it fails. Job data and results are never logged; the data is stored,
  redacted, as the run's `params`.
- **Schedules** come from the `cron` fields. On every start the worker
  schedules each job with a `cron` and removes every other stored schedule
  (jobs that no longer have one, and extra keyed schedules), so a deleted
  schedule stops firing.
- `JOBS_DISABLED_SCHEDULES=noop,refresh-leagues` turns those schedules off.
  The jobs still run when sent. A name that isn't in the list, or a job with no
  `cron`, stops the worker with an error.
- `JOBS_DISABLED=refresh-reference,trade2-reference,refresh-tree` turns the
  schedule off and keeps this worker from taking the jobs: one sent waits in its queue for another worker.
  A name that isn't in the list stops the worker with an error.

## Running a job on demand

```
pnpm job list                                   # every job, its schedule, source, dataset and params
pnpm job run refresh-leagues --data '{"force":true}'
pnpm job status <run id>
```

`--data` is one JSON argument, so quote it the way your shell needs:

```
pnpm job run refresh-leagues --data '{"force":true}'      # macOS, Linux
pnpm job run refresh-leagues --data "{\"force\":true}"    # Windows cmd.exe
pnpm job run refresh-leagues --data '{\"force\":true}'    # Windows PowerShell
```

`pnpm job run` checks the params against the job's schema, refuses a key the
schema does not name and a string or key holding a NUL byte or a lone
surrogate (Postgres cannot store either), writes a `queued` run (trigger `cli`, started by
`USER`, or `USERNAME` on Windows) and sends the pg-boss job in one transaction, then prints the run
id at once. The worker that takes the job runs it; until then
`pnpm job status` says no worker has taken it yet. A queued run whose
pg-boss job is gone (failed before any worker opened it, or deleted) shows as
`abandoned`. The CLI talks to
`DATABASE_URL` from `.env` and prints its host: run the local worker
(`pnpm worker`), or use `ENV_FILE=.env.shared` to start a job on the hosted
worker's database.

A job is not started twice: while a run with the same source and dataset (the
job name when it has neither) and the same `runKey` is queued, running, or
waiting for a pg-boss retry, another start returns that run instead. The
run log stores and compares the sha256 of the `runKey`, never the key itself,
so a secret in it never reaches the run log; read the key from the run's
params. Runs a cron schedule has sent but no worker has picked up yet are not
seen by this check.

- A job with `runLog: false` cannot be started on demand (nothing would take
  over its queued run).
- A chat job (`chat: true`) takes ids or URLs as params, never free text, and
  its params are flat: no nested objects. Chat tools start it with trigger
  `tool`.
- The first start after a deploy that adds a job is refused (`queue_missing`:
  "the worker has not registered job X yet") until the worker restarts.
- A start that waits more than 5 s for another start of the same key is
  refused (`busy`: "another start of job X is in progress: try again").
- With a database that does not answer, `pnpm job run` and `pnpm job status`
  give up after one 5 s connect timeout.

## Database

pg-boss keeps its tables in the `pgboss` schema. `pnpm db:migrate` installs
and upgrades it, after the Drizzle migrations. The worker never creates it: on
a database without it, start fails with `Job tables are missing: run pnpm
db:migrate`, and on one older than the installed pg-boss with `Job tables are
out of date: run pnpm db:migrate`. `db:migrate` waits for pg-boss's background
index builds to finish. `pnpm test:integration` installs it in the test
database.

## Try it

With the worker running, send `noop` from another shell (bash or zsh; it uses
`DATABASE_URL` and `HTTP_CONTACT` from `.env`):

```
pnpm --filter @poe2/jobs exec node --input-type=module -e "
import { loadConfig, loadEnvFile } from '@poe2/core'
import { noop, sendJob } from '@poe2/jobs'
import { PgBoss } from 'pg-boss'
loadEnvFile(process.env)
const boss = new PgBoss({ connectionString: loadConfig(process.env).DATABASE_URL, migrate: false })
await boss.start()
console.log(await sendJob(boss, noop, {}))
await boss.stop()
"
```

The worker logs a `job run` line with `outcome: completed` within a few
seconds, and `ingest_runs` has a `succeeded` run for `noop` with one
`nothing to do` event.
