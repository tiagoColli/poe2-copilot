# @poe2/jobs

Background jobs on [pg-boss](https://github.com/timgit/pg-boss), stored in the
same Postgres as everything else. pg-boss does the queues, retries, backoff,
expiry and cron. This package adds typed job definitions, one log line per run
and a schedule list declared in code.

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
  handler: async ({ force }, { logger, signal, sources, db }) => {
    const { data } = await sources.fetch(poeNinja, 'leagues', {})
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
| `handler`     | Gets the parsed data and the job context (below). Throw to fail the run; pg-boss retries it.                                          |

**The job context** is `{ logger, jobId, retryCount, signal, http, sources,
db }`. The worker builds one HTTP client and one database pool at startup,
shares them between all jobs and closes them on shutdown, after the running
jobs have finished or the 30 s stop limit has passed. A job never builds a client or a pool.

- `sources.fetch(adapter, endpoint, params)` calls a source with validation;
  `http` is the client itself, for a call an adapter does not cover (pass
  `signal` to stop it when the job is cancelled).
- `db` is always there: the worker does not start without `DATABASE_URL`.
- **One statement may run for 60 s.** Past that Postgres cancels it, the
  run fails with the database error and pg-boss retries the job. There is
  no per-job setting yet, and `set local statement_timeout` does not lift
  the limit: the client stops waiting 5 s after it either way. Split a long
  statement into batches. Never run a session-level `set statement_timeout`:
  it stays on the pooled connection for whoever borrows it next.
- A source error (`SourceSchemaError`, `HttpNetworkError`, …) is **not**
  turned into a `ToolError` as it is for a tool. It fails the run as it is,
  is logged with `job failed`, and pg-boss retries the job.
- In a job's test, build the context with `testJobContext({ sources, db })`
  from `@poe2/jobs/testing`. Its `http`, `sources` and `db` fail with a clear
  message until you pass your own.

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

- Each run writes one `job run` line with `job`, `jobId`, `retryCount`,
  `durationMs` and `outcome` (`completed` or `failed`), plus an `error` line
  when it fails. Job data and results are never logged.
- **Schedules** come from the `cron` fields. On every start the worker
  schedules each job with a `cron` and removes every other stored schedule
  (jobs that no longer have one, and extra keyed schedules), so a deleted
  schedule stops firing.
- `JOBS_DISABLED_SCHEDULES=noop,refresh-leagues` turns those schedules off.
  The jobs still run when sent. A name that isn't in the list, or a job with no
  `cron`, stops the worker with an error.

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
seconds.
