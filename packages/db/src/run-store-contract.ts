import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import {
  QUEUED_RUN_TTL_SECONDS,
  RunLogError,
  type RunClose,
  type RunOpen,
  type RunQueue,
  type RunStore,
} from './run-store.ts'

export type RunStoreRunner = (
  fn: (store: RunStore) => Promise<void>,
) => Promise<void>

const T0 = Date.UTC(2026, 0, 1)
const at = (ms: number) => new Date(T0 + ms)
const ZERO = { fetched: 0, upserted: 0, deleted: 0, skipped: 0 }

function opening(overrides: Partial<RunOpen> = {}): RunOpen {
  return {
    jobId: randomUUID(),
    job: 'noop',
    source: null,
    dataset: null,
    trigger: 'cron',
    startedBy: null,
    params: { n: 1 },
    attempt: 1,
    startedAt: at(0),
    expiresAt: at(900_000),
    ...overrides,
  }
}

function queueing(overrides: Partial<RunQueue> = {}): RunQueue {
  return {
    jobId: randomUUID(),
    job: 'video',
    source: 'youtube',
    dataset: 'summary',
    trigger: 'tool',
    startedBy: 'tiago',
    params: { id: 'a1' },
    startedAt: at(0),
    runKey: 'a1',
    ...overrides,
  }
}

function closing(overrides: Partial<RunClose> = {}): RunClose {
  return {
    attempt: 1,
    status: 'succeeded',
    finishedAt: at(1000),
    counts: ZERO,
    sourceVersion: null,
    rawHash: null,
    error: null,
    ...overrides,
  }
}

async function runLogError(promise: Promise<unknown>): Promise<RunLogError> {
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  )
  if (!(error instanceof RunLogError)) {
    throw new Error(`expected a RunLogError, got ${String(error)}`)
  }
  return error
}

async function stored(store: RunStore, id: string) {
  const found = await store.get(id)
  if (found === undefined) throw new Error(`run ${id} not found`)
  return found
}

export function runStoreContract(run: RunStoreRunner): void {
  test('open stores a running run at attempt 1 with the given times', () =>
    run(async store => {
      const open = opening({ source: 'ninja', dataset: 'items' })
      const id = await store.open(open)
      const { run, events } = await stored(store, id)

      expect(run).toEqual({
        id,
        parentRunId: null,
        jobId: open.jobId,
        job: 'noop',
        source: 'ninja',
        dataset: 'items',
        trigger: 'cron',
        startedBy: null,
        params: { n: 1 },
        status: 'running',
        attempt: 1,
        startedAt: at(0),
        finishedAt: null,
        expiresAt: at(900_000),
        ...ZERO,
        sourceVersion: null,
        rawHash: null,
        cost: {},
        error: null,
        runKey: null,
      })
      expect(events).toEqual([])
    }))

  test('a later attempt resumes the same run and clears what the attempt reports', () =>
    run(async store => {
      const first = opening({ trigger: 'cli', startedBy: 'tiago' })
      const id = await store.open(first)
      await store.event(id, {
        time: at(10),
        level: 'info',
        step: 'fetch',
        message: 'started',
      })
      await store.addCost(id, { usd: 0.25 })
      await store.close(
        id,
        closing({
          status: 'failed',
          counts: { fetched: 3, upserted: 2, deleted: 1, skipped: 4 },
          sourceVersion: '0.3.1',
          rawHash: 'abc',
          error: { name: 'Error', message: 'boom' },
        }),
      )

      const again = await store.open(
        opening({
          jobId: first.jobId,
          attempt: 2,
          trigger: 'admin',
          startedBy: null,
          params: { other: true },
          startedAt: at(5000),
          expiresAt: at(905_000),
        }),
      )
      const { run, events } = await stored(store, id)

      expect(again).toBe(id)
      expect(run).toMatchObject({
        status: 'running',
        attempt: 2,
        trigger: 'cli',
        startedBy: 'tiago',
        params: { n: 1 },
        startedAt: at(0),
        finishedAt: null,
        expiresAt: at(905_000),
        ...ZERO,
        sourceVersion: null,
        rawHash: null,
        cost: { usd: 0.25 },
        error: null,
      })
      expect(events.map(e => e.message)).toEqual(['started'])
    }))

  test('opening the same attempt twice is refused and leaves the run as it was', () =>
    run(async store => {
      const first = opening()
      const id = await store.open(first)
      await store.open(opening({ jobId: first.jobId, attempt: 2 }))

      const error = await runLogError(
        store.open(opening({ jobId: first.jobId, attempt: 2 })),
      )

      expect(error.message).toBe(`run ${id} is already at attempt 2`)
      expect((await stored(store, id)).run).toMatchObject({
        status: 'running',
        attempt: 2,
      })
    }))

  test('opening an older attempt is refused', () =>
    run(async store => {
      const first = opening()
      await store.open(first)
      await store.open(opening({ jobId: first.jobId, attempt: 2 }))

      await runLogError(store.open(opening({ jobId: first.jobId })))
    }))

  test('a close by an attempt a retry already replaced only writes an event', () =>
    run(async store => {
      const first = opening()
      const id = await store.open(first)
      await store.open(opening({ jobId: first.jobId, attempt: 2 }))

      const closed = await store.close(
        id,
        closing({ status: 'failed', counts: { ...ZERO, fetched: 9 } }),
      )
      const { run, events } = await stored(store, id)

      expect(closed).toBe(false)
      expect(run).toMatchObject({
        status: 'running',
        attempt: 2,
        fetched: 0,
        finishedAt: null,
      })
      expect(events).toEqual([
        expect.objectContaining({
          runId: id,
          time: at(1000),
          level: 'warn',
          message: 'attempt 1 ended after the next attempt started: failed',
        }),
      ])
    }))

  test('a second close by the same attempt keeps the first outcome and writes an event', () =>
    run(async store => {
      const id = await store.open(opening())
      const childId = await store.openChild(id, {
        dataset: 'mods',
        attempt: 1,
        startedAt: at(10),
      })
      const error = { name: 'Error', message: 'boom' }

      for (const runId of [childId, id]) {
        expect(
          await store.close(runId, closing({ status: 'failed', error })),
        ).toBe(true)
        expect(
          await store.close(
            runId,
            closing({ finishedAt: at(2000), counts: { ...ZERO, fetched: 4 } }),
          ),
        ).toBe(false)
      }

      for (const runId of [childId, id]) {
        const { run, events } = await stored(store, runId)
        expect(run).toMatchObject({
          status: 'failed',
          error,
          fetched: 0,
          finishedAt: at(1000),
        })
        expect(events).toEqual([
          expect.objectContaining({
            runId,
            time: at(2000),
            level: 'warn',
            message: 'attempt 1 closed again: succeeded',
          }),
        ])
      }
    }))

  test('a failed close after a succeeded one leaves the run succeeded', () =>
    run(async store => {
      const id = await store.open(opening())

      expect(await store.close(id, closing())).toBe(true)
      expect(
        await store.close(
          id,
          closing({
            status: 'failed',
            finishedAt: at(2000),
            error: { name: 'Error', message: 'late' },
          }),
        ),
      ).toBe(false)

      const { run, events } = await stored(store, id)
      expect(run).toMatchObject({
        status: 'succeeded',
        error: null,
        finishedAt: at(1000),
      })
      expect(events.map(e => e.message)).toEqual([
        'attempt 1 closed again: failed',
      ])
    }))

  test('close stores the status, counts, label, hash, error and finished_at', () =>
    run(async store => {
      const id = await store.open(opening())

      const closed = await store.close(
        id,
        closing({
          status: 'expired',
          counts: { fetched: 3, upserted: 5, deleted: 2, skipped: 1 },
          sourceVersion: '0.3.1',
          rawHash: 'f'.repeat(64),
          error: { name: 'Expired', message: 'job expired' },
        }),
      )

      expect(closed).toBe(true)
      expect((await stored(store, id)).run).toMatchObject({
        status: 'expired',
        finishedAt: at(1000),
        fetched: 3,
        upserted: 5,
        deleted: 2,
        skipped: 1,
        sourceVersion: '0.3.1',
        rawHash: 'f'.repeat(64),
        error: { name: 'Expired', message: 'job expired' },
      })
    }))

  test('addCost sums each key', () =>
    run(async store => {
      const id = await store.open(opening())
      await store.addCost(id, { inputTokens: 10 })
      await store.addCost(id, { inputTokens: 10 })
      await store.addCost(id, { usd: 0.5 })

      expect((await stored(store, id)).run.cost).toEqual({
        inputTokens: 20,
        usd: 0.5,
      })
    }))

  test('addCost is not guarded by the attempt', () =>
    run(async store => {
      const first = opening()
      const id = await store.open(first)
      await store.open(opening({ jobId: first.jobId, attempt: 2 }))
      await store.addCost(id, { usd: 1 })

      expect((await stored(store, id)).run.cost).toEqual({ usd: 1 })
    }))

  test('a child copies the parent and starts at the given attempt', () =>
    run(async store => {
      const parent = await store.open(
        opening({ source: 'ninja', trigger: 'cli', startedBy: 'tiago' }),
      )
      const child = await store.openChild(parent, {
        dataset: 'mods',
        attempt: 1,
        startedAt: at(50),
      })

      expect((await stored(store, child)).run).toEqual(
        expect.objectContaining({
          parentRunId: parent,
          jobId: null,
          job: 'noop',
          source: 'ninja',
          dataset: 'mods',
          trigger: 'cli',
          startedBy: 'tiago',
          params: {},
          status: 'running',
          attempt: 1,
          startedAt: at(50),
          expiresAt: at(900_000),
        }),
      )
    }))

  test('the same child twice in one attempt is refused', () =>
    run(async store => {
      const parent = await store.open(opening())
      const child = { dataset: 'mods', attempt: 1, startedAt: at(50) }
      await store.openChild(parent, child)

      await runLogError(store.openChild(parent, child))
    }))

  test('a later attempt resumes the child of an earlier one with the new expiry and clears what the attempt reports', () =>
    run(async store => {
      const first = opening()
      const parent = await store.open(first)
      const child = await store.openChild(parent, {
        dataset: 'mods',
        attempt: 1,
        startedAt: at(50),
      })
      await store.close(
        child,
        closing({
          status: 'failed',
          counts: { fetched: 2, upserted: 1, deleted: 1, skipped: 1 },
          sourceVersion: '0.3.1',
          rawHash: 'abc',
          error: { name: 'Error', message: 'boom' },
        }),
      )
      await store.open(
        opening({ jobId: first.jobId, attempt: 2, expiresAt: at(905_000) }),
      )

      const again = await store.openChild(parent, {
        dataset: 'mods',
        attempt: 2,
        startedAt: at(6000),
      })

      expect(again).toBe(child)
      expect((await stored(store, child)).run).toMatchObject({
        status: 'running',
        attempt: 2,
        ...ZERO,
        startedAt: at(50),
        finishedAt: null,
        expiresAt: at(905_000),
        sourceVersion: null,
        rawHash: null,
        error: null,
      })
    }))

  test('a child cost is added to the child and to its parent', () =>
    run(async store => {
      const parent = await store.open(opening())
      const child = await store.openChild(parent, {
        dataset: 'mods',
        attempt: 1,
        startedAt: at(50),
      })
      await store.addCost(parent, { usd: 1 })
      await store.addCost(child, { usd: 0.5, inputTokens: 7 })

      expect((await stored(store, child)).run.cost).toEqual({
        usd: 0.5,
        inputTokens: 7,
      })
      expect((await stored(store, parent)).run.cost).toEqual({
        usd: 1.5,
        inputTokens: 7,
      })
    }))

  test('closing a child stores its counts on the child only', () =>
    run(async store => {
      const parent = await store.open(opening())
      const child = await store.openChild(parent, {
        dataset: 'mods',
        attempt: 1,
        startedAt: at(50),
      })

      await store.close(child, closing({ counts: { ...ZERO, fetched: 4 } }))

      expect((await stored(store, child)).run).toMatchObject({
        status: 'succeeded',
        fetched: 4,
      })
      expect((await stored(store, parent)).run).toMatchObject({
        status: 'running',
        fetched: 0,
      })
    }))

  test('an event for a child belongs to the child', () =>
    run(async store => {
      const parent = await store.open(opening())
      const child = await store.openChild(parent, {
        dataset: 'mods',
        attempt: 1,
        startedAt: at(50),
      })
      await store.event(child, {
        time: at(60),
        level: 'debug',
        step: 'parse',
        message: 'ok',
        data: { rows: 3 },
      })

      expect((await stored(store, child)).events).toEqual([
        {
          id: expect.any(String) as string,
          runId: child,
          time: at(60),
          level: 'debug',
          step: 'parse',
          message: 'ok',
          data: { rows: 3 },
        },
      ])
      expect((await stored(store, parent)).events).toEqual([])
    }))

  test('events written in the same millisecond read back in call order', () =>
    run(async store => {
      const id = await store.open(opening())
      for (const message of ['one', 'two', 'three']) {
        await store.event(id, {
          time: at(10),
          level: 'info',
          step: 's',
          message,
        })
      }

      const { events } = await stored(store, id)
      expect(events.map(e => e.message)).toEqual(['one', 'two', 'three'])
      expect(events[0]?.data).toBeNull()
    }))

  test('events read back by time, not by write order', () =>
    run(async store => {
      const id = await store.open(opening())
      for (const [ms, message] of [
        [30, 'late'],
        [10, 'early'],
        [20, 'middle'],
      ] as const) {
        await store.event(id, {
          time: at(ms),
          level: 'info',
          step: 's',
          message,
        })
      }

      const { events } = await stored(store, id)
      expect(events.map(e => e.message)).toEqual(['early', 'middle', 'late'])
    }))

  test('null params are stored as an empty object', () =>
    run(async store => {
      const id = await store.open(opening({ params: null }))
      expect((await stored(store, id)).run.params).toEqual({})
    }))

  test('an event for an unknown run is refused', () =>
    run(async store => {
      const unknown = randomUUID()
      const error = await runLogError(
        store.event(unknown, {
          time: at(1),
          level: 'info',
          step: 's',
          message: 'm',
        }),
      )
      expect(error.message).toBe(`run ${unknown} not found`)
    }))

  test('a close for an unknown run is refused', () =>
    run(async store => {
      const unknown = randomUUID()
      const error = await runLogError(store.close(unknown, closing()))
      expect(error.message).toBe(`run ${unknown} not found`)
    }))

  test('get of an unknown run returns undefined', () =>
    run(async store => {
      expect(await store.get(randomUUID())).toBeUndefined()
    }))

  test('queue stores a queued run at attempt 0 that expires with the pg-boss retention', () =>
    run(async store => {
      const queued = queueing()
      const id = await store.queue(queued)
      const { run, events } = await stored(store, id)

      expect(run).toEqual({
        id,
        parentRunId: null,
        jobId: queued.jobId,
        job: 'video',
        source: 'youtube',
        dataset: 'summary',
        trigger: 'tool',
        startedBy: 'tiago',
        params: { id: 'a1' },
        status: 'queued',
        attempt: 0,
        startedAt: at(0),
        finishedAt: null,
        expiresAt: at(QUEUED_RUN_TTL_SECONDS * 1000),
        ...ZERO,
        sourceVersion: null,
        rawHash: null,
        cost: {},
        error: null,
        runKey: 'a1',
      })
      expect(QUEUED_RUN_TTL_SECONDS).toBe(1_209_600)
      expect(events).toEqual([])
    }))

  test("open takes over a queued run: running at attempt 1 with open's started_at, keeping trigger, started_by, params and run_key", () =>
    run(async store => {
      const queued = queueing()
      const id = await store.queue(queued)
      const opened = await store.open(
        opening({
          jobId: queued.jobId,
          job: 'video',
          trigger: 'cron',
          startedBy: null,
          params: { other: true },
          startedAt: at(5000),
          expiresAt: at(905_000),
        }),
      )

      expect(opened).toBe(id)
      const { run } = await stored(store, id)
      expect(run).toMatchObject({
        status: 'running',
        attempt: 1,
        startedAt: at(5000),
        expiresAt: at(905_000),
        trigger: 'tool',
        startedBy: 'tiago',
        params: { id: 'a1' },
        runKey: 'a1',
      })
    }))

  test('queueing the same job id twice is refused and leaves the first run as it was', () =>
    run(async store => {
      const queued = queueing()
      const id = await store.queue(queued)
      const error = await runLogError(
        store.queue({ ...queued, startedAt: at(10), runKey: 'b2' }),
      )

      expect(error.message).toBe(`run for job ${queued.jobId} already exists`)
      const { run } = await stored(store, id)
      expect(run).toMatchObject({ startedAt: at(0), runKey: 'a1' })
    }))

  test('a later attempt of a run that was never queued keeps the first started_at', () =>
    run(async store => {
      const first = opening()
      const id = await store.open(first)
      await store.open({ ...first, attempt: 2, startedAt: at(60_000) })

      const { run } = await stored(store, id)
      expect(run).toMatchObject({ attempt: 2, startedAt: at(0) })
    }))

  test('closing a queued run only writes an event and leaves it queued', () =>
    run(async store => {
      const id = await store.queue(queueing())
      const closed = await store.close(
        id,
        closing({ attempt: 0, status: 'failed' }),
      )

      expect(closed).toBe(false)
      const { run, events } = await stored(store, id)
      expect(run.status).toBe('queued')
      expect(events.map(e => e.level)).toEqual(['warn'])
    }))

  test('a queued run without a run key stores null', () =>
    run(async store => {
      const id = await store.queue(queueing({ runKey: null }))
      expect((await stored(store, id)).run.runKey).toBeNull()
    }))
}
