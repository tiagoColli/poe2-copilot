import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFileBlobBackend, createLogger, createRedactor } from '@poe2/core'
import {
  createDb,
  createRawStore,
  docs,
  ingestEvents,
  ingestRuns,
  installJobSchema,
  migrateDatabase,
  rawObjects,
  type DbHandle,
} from '@poe2/db'
import { createScratchDatabase, type ScratchDatabase } from '@poe2/db/testing'
import {
  createJobControl,
  createJobList,
  defineJob,
  PasteInputError,
  PasteRefusedError,
  patchNotesPaste,
  setGameVersionJob,
  setLeagueStartJob,
  type JobControl,
} from '@poe2/jobs'
import { rawRegistry } from '@poe2/sources'
import { and, eq, inArray } from 'drizzle-orm'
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
import { z } from 'zod'
import { shippedForms } from './forms.ts'
import { createSchedulePreview } from './schedule-preview.ts'
import { createAdminService } from './service.ts'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 120_000 })

const suffix = randomBytes(4).toString('hex')
const bossSchema = `pgboss_svc_${suffix}`
const by = `svc-${suffix}`
const NOW = new Date('2026-12-12T00:00:00Z')
let scratch: ScratchDatabase
let url: string
let handle: DbHandle
let db: DbHandle['db']
let pool: DbHandle['pool']
const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

const fixture = defineJob({
  name: `svc-fixture-${suffix}`,
  description: 'a fixture cron job',
  data: z.object({}),
  cron: '0 * * * *',
  source: `svc-src-${suffix}`,
  dataset: 'fixture',
  handler: () => null,
})
const noRunLog = defineJob({
  name: `svc-no-run-log-${suffix}`,
  description: 'a job that cannot be started on demand',
  data: z.object({}),
  runLog: false,
  handler: () => null,
})
const jobs = createJobList([
  fixture,
  noRunLog,
  patchNotesPaste,
  setGameVersionJob,
  setLeagueStartJob,
])
const forms = shippedForms(jobs)
let admin: PgBoss
let rawRoot: string
const controls: JobControl[] = []
const threads: number[] = []

function service(now: () => Date = () => NOW) {
  const control = createJobControl({
    pool,
    db,
    jobs,
    redactor: createRedactor({}),
    logger,
    trigger: 'admin',
    scope: 'all',
    bossSchema,
  })
  controls.push(control)
  return createAdminService({
    db,
    control,
    jobs,
    forms,
    rawStore: createRawStore({
      db,
      backend: createFileBlobBackend(rawRoot),
      registry: rawRegistry,
    }),
    rawRoot,
    database: 'localhost:5432/test',
    bossSchema,
    by,
    now,
    nextRun: createSchedulePreview(),
  })
}

beforeAll(async () => {
  scratch = await createScratchDatabase()
  url = scratch.url
  await migrateDatabase(url)
  handle = createDb(url)
  ;({ db, pool } = handle)
  rawRoot = mkdtempSync(join(tmpdir(), 'poe2-admin-svc-'))
  await installJobSchema(url, bossSchema)
  admin = new PgBoss({
    connectionString: url,
    schema: bossSchema,
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
  })
  admin.on('error', () => undefined)
  await admin.start()
  for (const job of jobs.list()) await admin.createQueue(job.name)
})

afterEach(async () => {
  for (const control of controls.splice(0)) await control.close()
  await db.delete(ingestRuns).where(eq(ingestRuns.startedBy, by))
  await db.delete(ingestRuns).where(eq(ingestRuns.source, fixture.source ?? ''))
  await pool.query(`delete from "${bossSchema}".job`)
  if (threads.length > 0) {
    await db.delete(docs).where(
      inArray(
        docs.sourceKey,
        threads.splice(0).map(id => `thread:${String(id)}`),
      ),
    )
  }
})

afterAll(async () => {
  await admin.stop({ graceful: false })
  await pool.query(`drop schema if exists "${bossSchema}" cascade`)
  rmSync(rawRoot, { recursive: true, force: true })
  await handle.close()
  await scratch.drop()
})

const window = {
  from: new Date('2020-01-01T00:00:00Z'),
  to: new Date('2099-01-01T00:00:00Z'),
  now: NOW,
}

async function insertRun(overrides: Partial<typeof ingestRuns.$inferInsert>) {
  await db.insert(ingestRuns).values({
    jobId: randomUUID(),
    job: fixture.name,
    source: fixture.source ?? null,
    dataset: fixture.dataset ?? null,
    trigger: 'cli',
    startedBy: by,
    status: 'succeeded',
    attempt: 1,
    startedAt: new Date('2026-12-01T00:00:00Z'),
    finishedAt: new Date('2026-12-01T00:01:00Z'),
    expiresAt: new Date('2026-12-01T01:00:00Z'),
    ...overrides,
  })
}

const patchNote = (threadId: number, replace = false) => ({
  url: `https://www.pathofexile.com/forum/view-thread/${String(threadId)}`,
  title: '0.5.5h Patch Notes',
  date: '2026-12-01',
  format: 'html' as const,
  body: '<h3>0.5.5h Patch Notes</h3><p>Pasted.</p>',
  replace,
})

function newThread(): number {
  const id = 9_100_000 + Math.floor(Math.random() * 800_000)
  threads.push(id)
  return id
}

async function storedRaw(body: string) {
  const hash = createHash('sha256').update(body, 'utf8').digest('hex')
  return db.select().from(rawObjects).where(eq(rawObjects.hash, hash))
}

async function feedNote(threadId: number) {
  await db.insert(docs).values({
    kind: 'patch_note',
    source: 'poe-forum',
    sourceKey: `thread:${String(threadId)}`,
    title: '0.5.5h Patch Notes',
    fetchedAt: NOW,
    contentHash: 'x',
    meta: { via: 'gggtracker' },
  })
}

describe('admin service', () => {
  test('V1: a job that never ran has a row of nulls, and health names the raw store root and usage', async () => {
    const health = await service().health()
    const row = health.jobs.find(job => job.job === fixture.name)
    expect(row).toMatchObject({
      known: true,
      lastRun: null,
      lastSuccess: null,
      failuresInRow: 0,
      scheduled: false,
    })
    for (const job of jobs.list()) {
      expect(health.jobs.some(found => found.job === job.name)).toBe(true)
    }
    expect(health.rawStore).toMatchObject({
      root: rawRoot,
      files: 0,
      bytes: 0,
      over: false,
    })
    expect(health.scheduler.alive).toBe(false)
    expect(health.database).toBe('localhost:5432/test')
  })

  test('V2: a started scheduler with the fixture cron shows its next run, and the manual jobs have none', async () => {
    const scheduler = new PgBoss({
      connectionString: url,
      schema: bossSchema,
      migrate: false,
      supervise: false,
      schedule: true,
    })
    scheduler.on('error', () => undefined)
    await scheduler.start()
    try {
      await scheduler.schedule(fixture.name, '0 * * * *', {})
      const health = await service(() => new Date()).health()
      expect(health.scheduler.alive).toBe(true)
      expect(health.jobs.find(job => job.job === fixture.name)).toMatchObject({
        scheduled: true,
        nextRun: expect.any(Date) as unknown,
      })
      expect(
        health.jobs.find(job => job.job === setGameVersionJob.name),
      ).toMatchObject({ scheduled: false, nextRun: null })
    } finally {
      await scheduler.unschedule(fixture.name)
      await scheduler.stop({ graceful: false })
    }
  })

  test('V3: runs filtered by trigger admin returns only the admin run', async () => {
    const svc = service()
    await svc.start(fixture.name, {})
    await insertRun({ trigger: 'cli' })
    const found = await svc.runs({
      ...window,
      job: fixture.name,
      trigger: 'admin',
    })
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ trigger: 'admin', startedBy: by })
    const all = await svc.runs({ ...window, job: fixture.name })
    expect(all).toHaveLength(2)
  })

  test('V4: start queues the job with trigger admin and the OS user', async () => {
    const result = await service().start('set-game-version', {
      label: '0.5.0',
      releasedAt: '2026-12-11',
    })
    if ('refused' in result) throw new Error(result.message)
    expect(result.started).toBe(true)
    const [row] = await db
      .select()
      .from(ingestRuns)
      .where(eq(ingestRuns.id, result.runId))
    expect(row).toMatchObject({
      trigger: 'admin',
      startedBy: by,
      status: 'queued',
      job: 'set-game-version',
    })
  })

  test('V5: starting patch-notes-paste is form_only and queues nothing', async () => {
    const result = await service().start('patch-notes-paste', {})
    expect(result).toMatchObject({ refused: 'form_only' })
    const queued = await pool.query<{ n: number }>(
      `select count(*)::int as n from "${bossSchema}".job where name = $1`,
      ['patch-notes-paste'],
    )
    expect(queued.rows[0]?.n).toBe(0)
  })

  test('V6: addPatchNote stores the body and queues patch-notes-paste with trigger admin', async () => {
    const svc = service()
    const request = patchNote(newThread())
    const result = await svc.addPatchNote(request)
    if ('refused' in result) throw new Error(result.message)
    expect(result.rawHash).toMatch(/^[0-9a-f]{64}$/)
    const store = createRawStore({
      db,
      backend: createFileBlobBackend(rawRoot),
      registry: rawRegistry,
    })
    expect((await store.get(result.rawHash ?? '')).toString('utf8')).toBe(
      request.body,
    )
    const [row] = await db
      .select()
      .from(ingestRuns)
      .where(eq(ingestRuns.id, result.runId))
    expect(row).toMatchObject({
      trigger: 'admin',
      startedBy: by,
      status: 'queued',
      job: 'patch-notes-paste',
    })
    expect(row?.runKey).toMatch(/^[0-9a-f]{64}$/)
  })

  test('V7: a paste over a feed note without replace is refused before anything is stored', async () => {
    const thread = newThread()
    await feedNote(thread)
    const svc = service()
    const request = {
      ...patchNote(thread),
      body: `<p>v7 ${String(thread)}</p>`,
    }
    await expect(svc.addPatchNote(request)).rejects.toBeInstanceOf(
      PasteRefusedError,
    )
    expect(await storedRaw(request.body)).toEqual([])
    const runs = await db
      .select()
      .from(ingestRuns)
      .where(
        and(
          eq(ingestRuns.job, 'patch-notes-paste'),
          eq(ingestRuns.startedBy, by),
        ),
      )
    expect(runs).toEqual([])
  })

  test('V8: the same paste with replace is queued', async () => {
    const thread = newThread()
    await feedNote(thread)
    const result = await service().addPatchNote(patchNote(thread, true))
    expect(result).toMatchObject({ started: true })
  })

  test('addPatchNote lists every field problem and stores nothing', async () => {
    const error = await service()
      .addPatchNote({ ...patchNote(newThread()), title: 'x', body: '' })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(PasteInputError)
    expect((error as PasteInputError).issues.map(issue => issue.field)).toEqual(
      ['title', 'body'],
    )
  })

  test('V9: with no queue registered the start is queue_missing and the raw object stays', async () => {
    await admin.deleteQueue('patch-notes-paste')
    try {
      const thread = newThread()
      const request = {
        ...patchNote(thread),
        body: `<p>v9 ${String(thread)}</p>`,
      }
      const result = await service().addPatchNote(request)
      const [stored] = await storedRaw(request.body)
      expect(stored).toBeDefined()
      expect(result).toMatchObject({
        refused: 'queue_missing',
        rawHash: stored?.hash,
      })
    } finally {
      await admin.createQueue('patch-notes-paste')
    }
  })

  test('V10: run(id) returns the run with its counts and its newest 500 events', async () => {
    const id = randomUUID()
    await insertRun({ id, fetched: 7, upserted: 5, skipped: 1, deleted: 1 })
    const start = Date.parse('2026-12-01T00:00:00Z')
    await db.insert(ingestEvents).values(
      Array.from({ length: 501 }, (_, i) => ({
        runId: id,
        time: new Date(start + i * 1000),
        level: 'info' as const,
        step: 'fetch',
        message: `event ${String(i)}`,
      })),
    )
    const view = await service().run(id)
    expect(view?.run).toMatchObject({
      id,
      fetched: 7,
      upserted: 5,
      skipped: 1,
      deleted: 1,
    })
    expect(view?.events).toHaveLength(500)
    expect(view?.events[0]).toMatchObject({ message: 'event 1' })
    expect(view?.events.at(-1)).toMatchObject({ message: 'event 500' })
    expect(view?.eventCount).toBe(501)
  })

  test('V10: a queued run waits for the worker and has no children', async () => {
    const svc = service()
    const started = await svc.start('set-game-version', {
      label: '0.5.0',
      releasedAt: '2026-12-11',
    })
    if ('refused' in started) throw new Error(started.message)
    const view = await svc.run(started.runId)
    expect(view).toMatchObject({
      waitingForWorker: true,
      run: { id: started.runId, status: 'queued' },
      events: expect.any(Array) as unknown,
      children: [],
    })
    expect(await svc.run('not-a-uuid')).toBeUndefined()
  })

  test('V11: health over a real run log shows a failed run after a success as 1 failure in a row', async () => {
    await insertRun({
      status: 'succeeded',
      startedAt: new Date('2026-12-01T00:00:00Z'),
      sourceVersion: '0.4.0',
    })
    await insertRun({
      status: 'failed',
      startedAt: new Date('2026-12-02T00:00:00Z'),
      sourceVersion: '0.5.0',
    })
    const health = await service().health()
    expect(health.jobs.find(job => job.job === fixture.name)).toMatchObject({
      failuresInRow: 1,
      versionLabel: '0.4.0',
      lastRun: { status: 'failed' },
      lastSuccess: { status: 'succeeded' },
    })
  })

  test('V12: jobs() lists every on-demand job with its params and its form id', () => {
    const listed = service().jobs()
    expect(listed.map(job => [job.name, job.form])).toEqual(
      expect.arrayContaining([
        ['patch-notes-paste', 'patch-note'],
        ['set-game-version', 'game-version'],
        ['set-league-start', 'league-start'],
        [fixture.name, null],
      ]),
    )
    expect(listed.map(job => job.name)).not.toContain(noRunLog.name)
    expect(
      listed.every(job => job.onDemand && 'properties' in job.params),
    ).toBe(true)
  })
})
