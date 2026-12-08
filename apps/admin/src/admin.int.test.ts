import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createFileBlobBackend, createLogger } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import {
  createDb,
  createRawStore,
  createRunStore,
  docs,
  gameVersions,
  ingestRuns,
  JOB_SCHEMA,
  leagues,
  migrateDatabase,
  type DbHandle,
} from '@poe2/db'
import { createScratchDatabase, type ScratchDatabase } from '@poe2/db/testing'
import {
  createJobList,
  patchNotesPaste,
  setGameVersionJob,
  setLeagueStartJob,
  startJobRunner,
} from '@poe2/jobs'
import { testJobRuntime } from '@poe2/jobs/testing'
import { rawRegistry } from '@poe2/sources'
import { eq } from 'drizzle-orm'
import { PgBoss } from 'pg-boss'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest'
import { startAdmin, type StartAdminResult } from './start.ts'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

const jobs = createJobList([
  patchNotesPaste,
  setGameVersionJob,
  setLeagueStartJob,
])
const silent = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
let scratch: ScratchDatabase
let handle: DbHandle
let root: string
let rawRoot: string
let queues: PgBoss
const opened: Extract<StartAdminResult, { code: 0 }>[] = []

beforeAll(async () => {
  scratch = await createScratchDatabase()
  await migrateDatabase(scratch.url)
  handle = createDb(scratch.url)
  root = mkdtempSync(join(tmpdir(), 'poe2-admin-'))
  rawRoot = join(root, 'raw')
  queues = new PgBoss({
    connectionString: scratch.url,
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
  })
  queues.on('error', () => undefined)
  await queues.start()
  for (const job of jobs.list()) await queues.createQueue(job.name)
})

afterEach(async () => {
  for (const admin of opened.splice(0)) await admin.close()
})

afterAll(async () => {
  await queues.stop({ graceful: false })
  await handle.close()
  rmSync(root, { recursive: true, force: true })
  await scratch.drop()
})

const env = (overrides: Record<string, string> = {}) => ({
  NODE_ENV: 'test',
  LOG_LEVEL: 'info',
  DATABASE_URL: scratch.url,
  RAW_STORE_PATH: rawRoot,
  ADMIN_PORT: '0',
  USER: 'admin-tester',
  ...overrides,
})

async function admin(
  overrides: Record<string, string> = {},
): Promise<{ port: number; host: string; logs: Capture }> {
  const logs = capture()
  const errors: string[] = []
  const result = await startAdmin({
    env: env(overrides),
    root,
    destination: logs.stream,
    stderr: message => errors.push(message),
    jobs,
  })
  if (result.code !== 0)
    throw new Error(`admin did not start: ${errors.join('\n')}`)
  opened.push(result)
  return { port: result.port, host: result.host, logs }
}

type Reply = { status: number; body: string }

function call(
  port: number,
  method: string,
  path: string,
  {
    body,
    headers = {},
  }: { body?: string; headers?: Record<string, string> } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...headers,
        },
      },
      res => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

async function runOnWorker(runId: string) {
  const runner = await startJobRunner({
    url: scratch.url,
    jobs,
    disabledSchedules: [],
    logger: silent,
    runtime: {
      ...testJobRuntime(),
      db: handle.db,
      rawStore: createRawStore({
        db: handle.db,
        backend: createFileBlobBackend(rawRoot),
        registry: rawRegistry,
      }),
      runStore: createRunStore(handle.db),
    },
    schema: JOB_SCHEMA,
  })
  try {
    for (let i = 0; i < 200; i += 1) {
      const [row] = await handle.db
        .select()
        .from(ingestRuns)
        .where(eq(ingestRuns.id, runId))
      if (row?.status === 'succeeded' || row?.status === 'failed') return row
      await sleep(100)
    }
    throw new Error(`run ${runId} did not finish`)
  } finally {
    await runner.stop()
  }
}

function runIdOf(reply: Reply): string {
  expect(reply.status).toBe(202)
  const { runId } = JSON.parse(reply.body) as { runId: string }
  return runId
}

describe('admin server', () => {
  test('E1: a job started over HTTP runs once on the worker with trigger admin', async () => {
    const { port } = await admin()
    const runId = runIdOf(
      await call(port, 'POST', '/api/admin/jobs/set-game-version/start', {
        body: JSON.stringify({
          params: { label: '0.5.0', releasedAt: '2026-12-11' },
        }),
      }),
    )
    const run = await runOnWorker(runId)
    expect(run).toMatchObject({
      status: 'succeeded',
      trigger: 'admin',
      startedBy: 'admin-tester',
      sourceVersion: '0.5.0',
    })
    const [version] = await handle.db
      .select()
      .from(gameVersions)
      .where(eq(gameVersions.version, '0.5.0'))
    expect(version).toMatchObject({
      releasedAt: new Date('2026-12-11T00:00:00Z'),
      releasedAtEstimated: false,
    })
    const runs = await handle.db
      .select()
      .from(ingestRuns)
      .where(eq(ingestRuns.job, 'set-game-version'))
    expect(runs).toHaveLength(1)
  })

  test('E2: a patch note posted over HTTP is stored by the worker', async () => {
    const { port } = await admin()
    const runId = runIdOf(
      await call(port, 'POST', '/api/admin/forms/patch-note', {
        body: JSON.stringify({
          url: 'https://www.pathofexile.com/forum/view-thread/4016602',
          title: '0.5.5h Patch Notes',
          date: '2026-12-01',
          format: 'html',
          body: '<h3>0.5.5h Patch Notes</h3><ul><li>Pasted change.</li></ul>',
        }),
      }),
    )
    const run = await runOnWorker(runId)
    expect(run).toMatchObject({ status: 'succeeded', trigger: 'admin' })
    const [doc] = await handle.db
      .select()
      .from(docs)
      .where(eq(docs.sourceKey, 'thread:4016602'))
    expect(doc?.meta).toMatchObject({ via: 'paste' })
    expect(doc?.body).toContain('Pasted change.')
  })

  test('E3: a foreign Host or Origin is refused with 403, a localhost Origin is accepted', async () => {
    const { port } = await admin()
    expect(
      (
        await call(port, 'GET', '/api/admin/health', {
          headers: { Host: 'evil.com' },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await call(port, 'POST', '/api/admin/jobs/nope/start', {
          body: '{}',
          headers: { Origin: 'http://evil.com' },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await call(port, 'POST', '/api/admin/jobs/nope/start', {
          body: '{}',
          headers: { Origin: `http://localhost:${String(port)}` },
        })
      ).status,
    ).toBe(404)
  })

  test('E3: a request that expects 100-continue goes through the same Host check', async () => {
    const { port } = await admin()
    const expectContinue = (host: string) =>
      call(port, 'POST', '/api/admin/jobs/nope/start', {
        body: '{}',
        headers: { Expect: '100-continue', Host: host },
      })
    expect((await expectContinue('evil.com')).status).toBe(403)
    expect((await expectContinue(`127.0.0.1:${String(port)}`)).status).toBe(404)
  })

  test('E4: the admin server listens on 127.0.0.1 even with HOSTED=true', async () => {
    const { port, host, logs } = await admin({ HOSTED: 'true' })
    expect(host).toBe('127.0.0.1')
    expect(logs.lines()).toContainEqual(
      expect.objectContaining({
        msg: 'admin started',
        url: `http://127.0.0.1:${String(port)}`,
      }),
    )
    expect((await call(port, 'GET', '/api/admin/health')).status).toBe(200)
  })

  test('E6: missing job tables fail the start with run pnpm db:migrate', async () => {
    const errors: string[] = []
    const result = await startAdmin({
      env: env(),
      root,
      stderr: message => errors.push(message),
      jobs,
      bossSchema: 'pgboss_missing',
    })
    expect(result).toEqual({ code: 1 })
    expect(errors).toEqual(['Job tables are missing: run pnpm db:migrate'])
  })

  test('E8: health over HTTP names the database without its password', async () => {
    const { port } = await admin()
    const reply = await call(port, 'GET', '/api/admin/health')
    expect(reply.status).toBe(200)
    const url = new URL(scratch.url)
    const health = JSON.parse(reply.body) as { database: string }
    expect(health.database).toBe(`${url.host}${url.pathname}`)
    expect(reply.body).not.toContain(`${url.username}:${url.password}@`)
    expect(reply.body).not.toContain(`:${url.password}@`)
    expect(health.database).not.toContain('@')
  })

  test('E9: a league start posted over HTTP is enqueued and the worker sets it with trigger admin', async () => {
    await handle.db
      .insert(leagues)
      .values({ name: 'Admin Rites', realm: 'poe2', active: true })
    const { port } = await admin()
    const runId = runIdOf(
      await call(port, 'POST', '/api/admin/jobs/set-league-start/start', {
        body: JSON.stringify({
          params: { league: 'Admin Rites', startsAt: '2026-09-04T20:00:00Z' },
        }),
      }),
    )
    const run = await runOnWorker(runId)
    expect(run).toMatchObject({
      status: 'succeeded',
      trigger: 'admin',
      sourceVersion: 'Admin Rites',
    })
    const [league] = await handle.db
      .select()
      .from(leagues)
      .where(eq(leagues.name, 'Admin Rites'))
    expect(league).toMatchObject({
      startsAt: new Date('2026-09-04T20:00:00Z'),
      startsAtEstimated: false,
    })
  })
})
