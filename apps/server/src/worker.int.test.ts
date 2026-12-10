import { Writable } from 'node:stream'
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  loadDatabaseConfig,
  loadEnvFile,
  type Clock,
  type HttpClient,
} from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { installJobSchema, migrateDatabase } from '@poe2/db'
import {
  createScratchDatabase,
  DROP_DATABASE_MS,
  queryDatabase as scratchQuery,
  type ScratchDatabase,
} from '@poe2/db/testing'
import { createJobList, defineJob, refreshReference, sendJob } from '@poe2/jobs'
import { createSources, repoe, type Sources } from '@poe2/sources'
import { replayClient, repoeFixtureFiles } from '@poe2/sources/testing'
import { sql } from 'drizzle-orm'
import pg from 'pg'
import { PgBoss } from 'pg-boss'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'vitest'
import { z } from 'zod'
import { createRuntime as createRealRuntime } from './runtime.ts'
import type { createRuntime } from './runtime.ts'
import { startSourceServer, type SourceServer } from './test-source-server.ts'
import { testAdapter, testRuntime } from './test-tools.ts'
import { startWorker } from './worker.ts'

loadEnvFile(process.env)
const testUrl = loadDatabaseConfig(process.env).TEST_DATABASE_URL
if (testUrl === undefined) throw new Error('TEST_DATABASE_URL is required')
const url: string = testUrl

const schema = `pgboss_w_${randomBytes(4).toString('hex')}`
let root: string

async function query(
  text: string,
  values: unknown[] = [],
): Promise<Record<string, unknown>[]> {
  const client = new pg.Client({ connectionString: url })
  try {
    await client.connect()
    return (await client.query<Record<string, unknown>>(text, values)).rows
  } finally {
    await client.end()
  }
}

async function dropSchema(name: string): Promise<void> {
  await query(`drop schema if exists "${name}" cascade`)
}

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-worker-int-')))
  await installJobSchema(url, schema)
})

afterAll(async () => {
  rmSync(root, { recursive: true, force: true })
  await dropSchema(schema)
})

function workerEnv() {
  return {
    NODE_ENV: 'test',
    LOG_LEVEL: 'info',
    HTTP_CONTACT: 'dev@example.com',
    DATABASE_URL: url,
  }
}

describe('startWorker against the test database', () => {
  test('logs worker started with the job names and closes once', async () => {
    const out = capture()
    const errors: string[] = []
    const result = await startWorker({
      env: { ...workerEnv(), JOBS_DISABLED_SCHEDULES: 'patch-notes' },
      root,
      destination: out.stream,
      stderr: message => {
        errors.push(message)
      },
      schema,
    })
    expect(errors).toEqual([])
    if (result.code !== 0) throw new Error('worker did not start')
    expect(out.lines()).toContainEqual(
      expect.objectContaining({
        msg: 'worker started',
        jobs: [
          'noop',
          'purge-run-events',
          'purge-http-cache',
          'fill-model-call-costs',
          'summarize-conversations',
          'purge-conversations',
          'refresh-reference',
          'refresh-tree',
          'patch-notes',
          'leagues',
          'trade2-reference',
          'patch-notes-paste',
          'set-game-version',
          'set-league-start',
        ],
        hosted: false,
      }),
    )
    expect(out.lines()).toContainEqual(
      expect.objectContaining({
        msg: 'schedules synced',
        scheduled: [
          'noop',
          'purge-run-events',
          'purge-http-cache',
          'fill-model-call-costs',
          'summarize-conversations',
          'purge-conversations',
          'refresh-reference',
          'leagues',
          'trade2-reference',
        ],
      }),
    )
    await expect(result.close()).resolves.toBeUndefined()
    await expect(result.close()).resolves.toBeUndefined()
  })

  test('fails with a migrate hint when the job schema is not installed', async () => {
    const missing = `pgboss_m_${randomBytes(4).toString('hex')}`
    const errors: string[] = []
    try {
      const result = await startWorker({
        env: workerEnv(),
        root,
        destination: capture().stream,
        stderr: message => {
          errors.push(message)
        },
        schema: missing,
      })
      expect(result.code).toBe(1)
    } finally {
      await dropSchema(missing)
    }
    const err = errors.join('\n')
    expect(err).toBe('Job tables are missing: run pnpm db:migrate')
    expect(err).not.toContain(url)
  })

  test('fails with a migrate hint when the job schema is older than pg-boss', async () => {
    const stale = `pgboss_s_${randomBytes(4).toString('hex')}`
    const errors: string[] = []
    try {
      await installJobSchema(url, stale)
      await query(`update "${stale}".version set version = version - 1`)
      const result = await startWorker({
        env: workerEnv(),
        root,
        destination: capture().stream,
        stderr: message => {
          errors.push(message)
        },
        schema: stale,
      })
      expect(result.code).toBe(1)
    } finally {
      await dropSchema(stale)
    }
    expect(errors.join('\n')).toBe(
      'Job tables are out of date: run pnpm db:migrate',
    )
  })
})

describe('a job uses the worker’s runtime', () => {
  const notes = sql.identifier('e015_notes')
  let database: ScratchDatabase
  let source: SourceServer
  let sender: PgBoss

  const fetching = defineJob({
    name: `w15-${randomBytes(4).toString('hex')}`,
    description: 'Fetches a test source and writes what it got.',
    data: z.object({
      base: z.string(),
      endpoint: z.enum(['list', 'slow']),
    }),
    retry: { retryLimit: 0 },
    handler: async ({ base, endpoint }, ctx) => {
      const sources: Sources<'demo'> = ctx.sources
      const http = ctx.http as HttpClient<string>
      const { data } = await sources.fetch(
        testAdapter('demo', base),
        endpoint,
        {},
      )
      const raw = await http.getCached('demo', `${base}/raw`)
      const note = `${endpoint}:${String(data[0]?.id)}:${String(raw.statusCode)}`
      await ctx.db.execute(sql`insert into ${notes} (note) values (${note})`)
    },
  })

  const sleeping = defineJob({
    name: `w15-sleep-${randomBytes(4).toString('hex')}`,
    description: 'Runs one statement that sleeps in the database.',
    data: z.object({ seconds: z.number() }),
    retry: { retryLimit: 0 },
    handler: async ({ seconds }, ctx) => {
      await ctx.db.execute(sql`select pg_sleep(${seconds})`)
    },
  })

  const setting = defineJob({
    name: `w15-setting-${randomBytes(4).toString('hex')}`,
    description: 'Writes the statement timeout of its database connection.',
    data: z.object({}),
    retry: { retryLimit: 0 },
    handler: async (_data, ctx) => {
      const shown = await ctx.db.execute<{ statement_timeout: string }>(
        sql`show statement_timeout`,
      )
      const note = `statement_timeout:${String(shown.rows[0]?.statement_timeout)}`
      await ctx.db.execute(sql`insert into ${notes} (note) values (${note})`)
    },
  })

  const storing = defineJob({
    name: `w15-raw-${randomBytes(4).toString('hex')}`,
    description: 'Puts bytes in the raw store and writes their hash.',
    data: z.object({ text: z.string() }),
    retry: { retryLimit: 0 },
    handler: async ({ text }, ctx) => {
      const hash = await ctx.rawStore.put(
        'poe-ninja',
        'leagues',
        null,
        Buffer.from(text),
        { contentType: 'text/plain' },
      )
      await ctx.db.execute(sql`insert into ${notes} (note) values (${hash})`)
    },
  })

  function counting() {
    const state = { built: 0, closed: 0, onClose: () => Promise.resolve() }
    const createCounted: typeof createRuntime = options => {
      state.built += 1
      const runtime = testRuntime(options, { demo: source.base })
      return {
        ...runtime,
        close: async () => {
          state.closed += 1
          await state.onClose()
          await runtime.close()
        },
      }
    }
    return { state, createCounted }
  }

  async function savedNotes(): Promise<unknown[]> {
    const rows = await scratchQuery<{ note: string }>(
      database.url,
      'select note from e015_notes order by note',
    )
    return rows.map(row => row.note)
  }

  async function worker(
    createCounted: typeof createRuntime,
    env: Record<string, string> = {},
  ) {
    const errors: string[] = []
    const out = capture()
    const result = await startWorker({
      env: { ...workerEnv(), DATABASE_URL: database.url, ...env },
      root,
      destination: out.stream,
      stderr: message => errors.push(message),
      jobs: createJobList([fetching, sleeping, setting, storing]),
      createRuntime: createCounted,
    })
    if (result.code !== 0) throw new Error(errors.join('\n'))
    return { result, out }
  }

  beforeAll(async () => {
    database = await createScratchDatabase()
    await migrateDatabase(database.url)
    await scratchQuery(
      database.url,
      'create table e015_notes (note text not null)',
    )
    sender = new PgBoss({
      connectionString: database.url,
      migrate: false,
      supervise: false,
      schedule: false,
    })
    sender.on('error', () => undefined)
    await sender.start()
  }, 60_000)

  afterAll(async () => {
    try {
      await sender.stop({ graceful: false })
    } finally {
      await database.drop()
    }
  }, DROP_DATABASE_MS)

  beforeEach(async () => {
    source = await startSourceServer()
    await scratchQuery(database.url, 'delete from e015_notes')
  })

  afterEach(async () => {
    await source.close()
  })

  test('a job uses ctx.http, ctx.sources and ctx.db in one run', async () => {
    const { state, createCounted } = counting()
    const { result, out } = await worker(createCounted)
    try {
      expect(out.lines()).toContainEqual(
        expect.objectContaining({ msg: 'worker started', cache: 'postgres' }),
      )
      await sendJob(sender, fetching, { base: source.base, endpoint: 'list' })
      await expect.poll(savedNotes, { timeout: 15_000 }).toEqual(['list:a:200'])
      expect(source.seen.map(request => request.url).sort()).toEqual([
        '/list',
        '/raw',
      ])
      // the handler's last write is visible before the run is closed and logged
      await expect
        .poll(() => out.lines(), { timeout: 15_000 })
        .toContainEqual(
          expect.objectContaining({ msg: 'job run', outcome: 'completed' }),
        )
    } finally {
      await result.close()
    }
    expect(state).toMatchObject({ built: 1, closed: 1 })
  }, 30_000)

  test('the worker gives jobs a raw store under RAW_STORE_PATH', async () => {
    const rawRoot = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-raw-')))
    const { createCounted } = counting()
    const { result } = await worker(createCounted, {
      RAW_STORE_PATH: rawRoot,
    }).catch((error: unknown) => {
      rmSync(rawRoot, { recursive: true, force: true })
      throw error
    })
    try {
      await sendJob(sender, storing, { text: 'raw bytes' })
      await expect.poll(savedNotes, { timeout: 15_000 }).toHaveLength(1)
      const [hash] = (await savedNotes()) as string[]
      if (hash === undefined) throw new Error('no hash saved')
      const file = join(rawRoot, 'sha256', hash.slice(0, 2), hash)
      expect(existsSync(file)).toBe(true)
      expect(readFileSync(file, 'utf8')).toBe('raw bytes')
      const rows = await scratchQuery<{ source: string; dataset: string }>(
        database.url,
        'select source, dataset from raw_objects where hash = $1',
        [hash],
      )
      expect(rows).toEqual([{ source: 'poe-ninja', dataset: 'leagues' }])
    } finally {
      await result.close()
      rmSync(rawRoot, { recursive: true, force: true })
    }
  }, 30_000)

  test('close waits for a running job before closing the client', async () => {
    const { state, createCounted } = counting()
    const { result } = await worker(createCounted)
    const notesAtRuntimeClose: unknown[][] = []
    state.onClose = async () => {
      notesAtRuntimeClose.push(await savedNotes())
    }
    try {
      await sendJob(sender, fetching, { base: source.base, endpoint: 'slow' })
      await expect
        .poll(() => source.seen.map(request => request.url), {
          timeout: 15_000,
        })
        .toContain('/slow')
      expect(await savedNotes()).toEqual([])
    } finally {
      await Promise.all([result.close(), result.close()])
    }
    expect(await savedNotes()).toEqual(['slow:a:200'])
    expect(notesAtRuntimeClose).toEqual([['slow:a:200']])
    expect(state).toMatchObject({ built: 1, closed: 1 })
  }, 30_000)

  test('a job whose query hangs fails inside the bound and the next job runs', async () => {
    const { result, out } = await worker(options =>
      testRuntime(
        { ...options, dbStatementTimeoutMs: 300 },
        { demo: source.base },
      ),
    )
    const runs = () => out.lines().filter(line => line.msg === 'job run')
    try {
      await sendJob(sender, sleeping, { seconds: 2 })
      await expect.poll(runs, { timeout: 15_000 }).toHaveLength(1)
      const [failed] = runs()
      expect(failed).toMatchObject({ outcome: 'failed' })
      expect(failed?.durationMs).toBeGreaterThanOrEqual(295)
      expect(failed?.durationMs).toBeLessThan(2000)
      expect(out.lines()).toContainEqual(
        expect.objectContaining({
          msg: 'job failed',
          err: expect.objectContaining({
            message: expect.stringContaining(
              'canceling statement due to statement timeout',
            ) as string,
          }) as unknown,
        }),
      )
      await sendJob(sender, setting, {})
      await expect
        .poll(savedNotes, { timeout: 15_000 })
        .toEqual(['statement_timeout:300ms'])
    } finally {
      await result.close()
    }
  }, 30_000)

  test('the worker’s connections carry the 60 s statement timeout', async () => {
    const { result } = await worker(counting().createCounted)
    try {
      await sendJob(sender, setting, {})
      await expect
        .poll(savedNotes, { timeout: 15_000 })
        .toEqual(['statement_timeout:1min'])
    } finally {
      await result.close()
    }
  }, 30_000)

  test('a started line that cannot be written stops the runner and closes the runtime once', async () => {
    const connections = async () => {
      const [row] = await scratchQuery<{ open: number }>(
        database.url,
        `select count(*)::int as open from pg_stat_activity
         where datname = current_database() and pid <> pg_backend_pid()`,
      )
      return row?.open
    }
    const before = await connections()
    const { state, createCounted } = counting()
    const errors: string[] = []
    const result = await startWorker({
      env: { ...workerEnv(), DATABASE_URL: database.url },
      root,
      destination: new Writable({
        write(chunk: Buffer, _encoding, done) {
          if (chunk.toString().includes('"worker started"')) {
            throw new Error('log sink down')
          }
          done()
        },
      }),
      stderr: message => errors.push(message),
      jobs: createJobList([fetching]),
      createRuntime: createCounted,
    })
    expect(result).toEqual({ code: 1 })
    expect(errors.join('\n')).toContain('log sink down')
    expect(state).toMatchObject({ built: 1, closed: 1 })
    await expect.poll(connections, { timeout: 5000 }).toBe(before)
  }, 30_000)

  test('a worker that cannot start closes the runtime once', async () => {
    const missing = `pgboss_m_${randomBytes(4).toString('hex')}`
    const { state, createCounted } = counting()
    const errors: string[] = []
    try {
      const result = await startWorker({
        env: workerEnv(),
        root,
        destination: capture().stream,
        stderr: message => errors.push(message),
        schema: missing,
        createRuntime: createCounted,
      })
      expect(result).toEqual({ code: 1 })
    } finally {
      await dropSchema(missing)
    }
    expect(errors).toEqual(['Job tables are missing: run pnpm db:migrate'])
    expect(state).toMatchObject({ built: 1, closed: 1 })
  })
})

describe('refresh-reference through the worker', () => {
  let database: ScratchDatabase
  let rawRoot: string
  let sender: PgBoss

  function skippingClock(): Clock {
    let now = Date.now()
    return {
      now: () => now,
      sleep: ms => {
        now += ms
        return Promise.resolve()
      },
    }
  }

  beforeAll(async () => {
    database = await createScratchDatabase()
    await migrateDatabase(database.url)
    rawRoot = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-refresh-')))
    sender = new PgBoss({
      connectionString: database.url,
      migrate: false,
      supervise: false,
      schedule: false,
    })
    sender.on('error', () => undefined)
    await sender.start()
  }, 60_000)

  afterAll(async () => {
    try {
      await sender.stop({ graceful: false })
    } finally {
      await database.drop()
      rmSync(rawRoot, { recursive: true, force: true })
    }
  }, DROP_DATABASE_MS)

  test('refresh-reference runs on demand', async () => {
    const replay = await replayClient(repoeFixtureFiles(), {
      adapters: [repoe],
      clock: skippingClock(),
    })
    const replaying: typeof createRuntime = options => {
      const runtime = createRealRuntime(options)
      return {
        ...runtime,
        http: replay.http,
        sources: createSources(replay.http),
        close: async () => {
          await runtime.close()
          await replay.close()
        },
      }
    }
    const errors: string[] = []
    const result = await startWorker({
      env: {
        ...workerEnv(),
        DATABASE_URL: database.url,
        RAW_STORE_PATH: rawRoot,
        JOBS_DISABLED_SCHEDULES: 'refresh-reference',
      },
      root,
      destination: capture().stream,
      stderr: message => errors.push(message),
      jobs: createJobList([refreshReference]),
      createRuntime: replaying,
    })
    if (result.code !== 0) throw new Error(errors.join('\n'))
    try {
      await sendJob(sender, refreshReference, {})
      const finished = async () =>
        scratchQuery<{ status: string; children: number }>(
          database.url,
          `select r.status, (select count(*)::int from ingest_runs c
             where c.parent_run_id = r.id and c.status = 'succeeded') as children
           from ingest_runs r
           where r.job = 'refresh-reference' and r.parent_run_id is null`,
        )
      await expect
        .poll(finished, { timeout: 60_000, interval: 250 })
        .toEqual([{ status: 'succeeded', children: 16 }])
      const mods = await scratchQuery<{ count: number }>(
        database.url,
        'select count(*)::int as count from ref_mods',
      )
      expect(mods[0]?.count).toBeGreaterThan(0)
    } finally {
      await result.close()
    }
  }, 120_000)
})
