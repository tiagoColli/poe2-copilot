# @poe2/admin

The admin API: job health, the run log, starting jobs, and forms for the
data people enter by hand. `apps/admin` serves it with `pnpm admin`, on
`127.0.0.1:ADMIN_PORT` (default 8788) only, over `DATABASE_URL`. There is no
login: the API is local only, and it refuses a foreign `Host` or `Origin`
with 403.

Start the admin and the worker from the same checkout: the raw store path
resolves from the repo root, and the worker reads the patch-note bodies the
admin stores there. Health shows the resolved raw store root. Health also
shows which database the admin uses (`host:port/name`); it is meant for the
local database.

## Routes

All routes are under `/api/admin`. A start answers **202**: the worker does
the work. Any other error is 500 `{ "error": "internal" }`, logged and never
echoed.

| Route                     | Answers                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`             | `{ now, database, scheduler: { alive, lastHeartbeat }, rawStore: { root, files, bytes, alarmBytes, over }, jobs: [...] }` |
| `GET /runs`               | the runs that match the query (below), newest first                                                                       |
| `GET /runs/<id>`          | one run with its counts, its newest 500 events and its children; 404 when unknown                                         |
| `GET /jobs`               | every on-demand job with its `params` JSON Schema and its `form` id (or null)                                             |
| `POST /jobs/<name>/start` | body `{ "params": { ... } }` (or empty, still sent as JSON); 202 `{ runId, jobId, started }`                              |
| `GET /forms`              | the form registry                                                                                                         |
| `POST /forms/patch-note`  | body `{ url, title, date, format: "html" \| "markdown", body, replace? }`; 202 `{ runId, jobId, started, rawHash }`       |

```
curl -s localhost:8788/api/admin/health
curl -s 'localhost:8788/api/admin/runs?job=patch-notes&status=failed'
curl -s -X POST localhost:8788/api/admin/jobs/set-game-version/start \
  -H 'Content-Type: application/json' \
  -d '{"params":{"label":"0.5.0","releasedAt":"2026-12-11"}}'
```

`started: false` means the same request is already queued or running: the
answer names that run.

A health row is one job and source: one per run-log key, one for a listed job
that never ran, and one for a registered schedule of a job no longer listed
(`known: false`). `scheduled` says whether the worker registered the job's
schedule (a job in `JOBS_DISABLED_SCHEDULES` keeps its `cron` with
`scheduled: false`); `nextRun` comes from pg-boss's own schedule walk.
`scheduler.alive` is true while a scheduling worker's heartbeat is at most
three intervals old on the database clock, the rule pg-boss itself uses.
`versionLabel` is the source version of the last success.

### Runs query

| Key                 | Value                                                              |
| ------------------- | ------------------------------------------------------------------ |
| `job`               | job name                                                           |
| `source`, `dataset` | a value; empty (`source=`) means none                              |
| `status`            | `queued`, `running`, `succeeded`, `failed`, `expired`, `abandoned` |
| `trigger`           | `cron`, `admin`, `cli`, `tool`                                     |
| `from`, `to`        | a date (00:00 UTC) or an ISO time with seconds and Z or an offset  |
| `limit`             | 1 to 500, default 200                                              |
| `includeChildren`   | `true` or `false`                                                  |

`to` is exclusive and defaults to now; `from` defaults to a week before `to`.
One day is `from=2026-12-01&to=2026-12-02`. Write an offset's `+` as `%2B`
(`2026-12-01T10:00:00%2B02:00`): in a query string `+` is a space. An unknown
or repeated key is 400 `invalid_query`.

### Refusals

A refused start answers `{ "error": <kind>, "message", "issues"? }`; a
refused patch note also carries the `rawHash` it already stored:

| Kind             | Status | When                                                           |
| ---------------- | ------ | -------------------------------------------------------------- |
| `unknown_job`    | 404    | no such job                                                    |
| `not_on_demand`  | 409    | the job writes no run                                          |
| `form_only`      | 409    | `patch-notes-paste`: use `POST /forms/patch-note`              |
| `invalid_params` | 400    | params do not match the job's schema; `issues` lists them      |
| `bad_run_key`    | 422    | the job could not build its run key                            |
| `queue_missing`  | 409    | no worker has created the job's queue yet: start `pnpm worker` |
| `busy`           | 409    | another start of the same request holds the lock; try again    |

Every POST must say `Content-Type: application/json`, even with an empty
body, or it is 415: a request without it could come from another page
without a preflight. Bad JSON is 400 `invalid_json`, a declared or actual
body over the cap 413 (a body that runs on more than 16 MiB past the cap
has its connection cut instead), and a body that does not fit the route
400 `invalid_input`. Every `issues` entry is `{ field, message }`, `field`
being the dotted path (empty for the whole body).

## Dates

The manual jobs and the runs query take `YYYY-MM-DD` or an ISO time with
seconds and `Z` or an offset. Unlike `pnpm game-version:set`, they refuse a
time without seconds (`2026-12-11T19:00Z`) and a lowercase `t` or `z`.

## Forms

The registry (`forms.ts`) holds one entry per form: `{ id, title, job, route,
input }`, where `input` is the JSON Schema of what the form posts. Creating it
refuses a duplicate id, a job that is not listed, and two forms on one job.

| Form           | Job                 | Route                                         |
| -------------- | ------------------- | --------------------------------------------- |
| `patch-note`   | `patch-notes-paste` | `POST /api/admin/forms/patch-note`            |
| `league-start` | `set-league-start`  | `POST /api/admin/jobs/set-league-start/start` |
| `game-version` | `set-game-version`  | `POST /api/admin/jobs/set-game-version/start` |

The patch note takes what `pnpm patch-note:add` takes, with the file's text in
`body` (at most 1,000,000 bytes once decoded; the request itself may be up to
4 MiB, since JSON escaping makes HTML longer). Every field problem is listed in
one 400 `invalid_input`. A paste over a note the feed stored is 409
`paste_refused` unless `replace` is true. The body is stored in the raw store
before the job is queued; a refused start leaves it there, and a retry stores
nothing new.

Forms added later by their tickets: a video to summarize, a guide link, and the
playbook review queue.
