import type { Logger, RunRedactor } from '@poe2/core'
import type { EventLevel, RunClose, RunCounts, RunStore } from '@poe2/db'

/** What a handler writes to its run through `ctx.run`. */
export type RunLog = {
  /** Writes one event. Resolves once written; a failed write is logged and still resolves. */
  event(
    level: EventLevel,
    step: string,
    message: string,
    data?: unknown,
  ): Promise<void>
  /** Adds to the run's counts, written when the run closes. */
  count(counts: Partial<RunCounts>): void
  /** The source's version label for this run (last call wins). */
  setLabel(label: string): void
  /** The hash of the raw data this run imported (last call wins). */
  setRawHash(hash: string): void
  /** Adds money or tokens spent, by key. Written at once, and kept across attempts. */
  addCost(cost: Readonly<Record<string, number>>): Promise<void>
  /** Runs `fn` as the child run of one dataset, closed with its outcome; rethrows its error. */
  dataset<T>(name: string, fn: (run: ChildRunLog) => T | Promise<T>): Promise<T>
  /** Keeps `text`, and any 32-character run of it, out of every later write of this run. */
  protect(text: string): void
}

/** The `RunLog` of a dataset's child run: a child has no datasets of its own. */
export type ChildRunLog = Omit<RunLog, 'dataset'>

export type CloseStatus = RunClose['status']

/** `aborted` is the signal as the handler settled, not later. */
export function closeStatus({
  threw,
  aborted,
}: {
  threw: boolean
  aborted: boolean
}): CloseStatus {
  if (aborted) return 'expired'
  return threw ? 'failed' : 'succeeded'
}

export type Settled = { threw: boolean; error: unknown; aborted: boolean }

export type RunLogHandle = {
  log: RunLog
  /** Waits for every dataset and every write this run and its children started. */
  flush(): Promise<void>
  /** Closes the run with `settled`'s status; false when a later attempt owns it. */
  close(settled: Settled, signal: AbortSignal): Promise<boolean>
}

type Writes = { tail: Promise<void> }

type Scope = {
  store: RunStore
  redactor: RunRedactor
  logger: Logger
  signal: AbortSignal
  attempt: number
  writes: Writes
  costKeys: Set<string>
}

const COUNT_KEYS = ['fetched', 'upserted', 'deleted', 'skipped'] as const

export const MAX_RUN_COUNT = 2_147_483_647
export const MAX_DATASET_NAME_LENGTH = 200
export const MAX_COST_KEY_LENGTH = 64
export const MAX_COST_KEYS = 64

function zeroCounts(): RunCounts {
  return { fetched: 0, upserted: 0, deleted: 0, skipped: 0 }
}

function checkCounts(counts: Partial<RunCounts>): void {
  for (const [key, value] of Object.entries(counts) as [string, unknown][]) {
    if (!(COUNT_KEYS as readonly string[]).includes(key)) {
      throw new TypeError(`unknown run count: ${key}`)
    }
    if (value === undefined) continue
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < 0
    ) {
      throw new TypeError(
        `run count ${key} must be a non-negative integer, got ${typeof value === 'number' ? String(value) : typeof value}`,
      )
    }
  }
}

function checkCost(cost: Readonly<Record<string, number>>): void {
  for (const [key, value] of Object.entries(cost)) {
    if (key.length > MAX_COST_KEY_LENGTH) {
      throw new TypeError(
        `run cost key over ${String(MAX_COST_KEY_LENGTH)} characters`,
      )
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new TypeError(
        `run cost ${key} must be a finite non-negative number, got ${String(value)}`,
      )
    }
  }
}

function reasonMessage(reason: unknown): string {
  if (reason instanceof Error) return reason.message
  return typeof reason === 'string' ? reason : 'the job expired'
}

function checkDatasetName(name: unknown): void {
  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    name.length > MAX_DATASET_NAME_LENGTH
  ) {
    throw new TypeError(
      `a dataset name is 1 to ${String(MAX_DATASET_NAME_LENGTH)} characters`,
    )
  }
}

function addCounts(into: RunCounts, from: Readonly<RunCounts>): void {
  for (const key of COUNT_KEYS) into[key] += from[key]
}

function createScopedRunLog(
  scope: Scope,
  runId: string | PromiseLike<string>,
  parent: RunCounts | undefined,
): RunLogHandle {
  const { store, redactor, logger, writes } = scope
  const id = Promise.resolve(runId)
  const known = typeof runId === 'string' ? { runId } : {}
  const counts = zeroCounts()
  const datasets = new Set<string>()
  const running = new Set<Promise<void>>()
  let label: string | null = null
  let rawHash: string | null = null

  function write(
    what: string,
    fn: (runId: string) => Promise<unknown>,
  ): Promise<void> {
    const done = writes.tail
      .then(async () => fn(await id))
      .then(
        () => undefined,
        (error: unknown) => {
          logger.error({ errorName: errorName(error), ...known }, what)
        },
      )
    writes.tail = done
    return done
  }

  const log: RunLog = {
    event(level, step, message, data) {
      const time = new Date()
      const input = {
        time,
        level,
        step: redactor.text(step),
        message: redactor.text(message),
        ...(data === undefined ? {} : { data: redactor.value(data) }),
      }
      return write('run event write failed', to => store.event(to, input))
    },

    count(more) {
      checkCounts(more)
      const next = { ...counts }
      for (const key of COUNT_KEYS) {
        next[key] += more[key] ?? 0
        if (next[key] > MAX_RUN_COUNT) {
          throw new TypeError(
            `run count ${key} would pass ${String(MAX_RUN_COUNT)}`,
          )
        }
      }
      Object.assign(counts, next)
    },

    setLabel(value) {
      label = redactor.text(value)
    },

    setRawHash(value) {
      rawHash = redactor.text(value)
    },

    addCost(cost) {
      checkCost(cost)
      const copy = Object.fromEntries(
        Object.entries(cost).map(([key, value]) => [redactor.text(key), value]),
      )
      const added = Object.keys(copy).filter(key => !scope.costKeys.has(key))
      if (scope.costKeys.size + added.length > MAX_COST_KEYS) {
        throw new TypeError(
          `a run has at most ${String(MAX_COST_KEYS)} cost keys`,
        )
      }
      for (const key of added) scope.costKeys.add(key)
      if (Object.keys(copy).length === 0) return Promise.resolve()
      return write('run cost write failed', to => store.addCost(to, copy))
    },

    dataset<T>(
      name: string,
      fn: (run: ChildRunLog) => T | Promise<T>,
    ): Promise<T> {
      const task = runDataset(name, fn)
      const tracked = task.then(
        () => undefined,
        () => undefined,
      )
      running.add(tracked)
      void tracked.then(() => running.delete(tracked))
      return task
    },

    protect(text) {
      redactor.protect(text)
    },
  }

  async function runDataset<T>(
    name: string,
    fn: (run: ChildRunLog) => T | Promise<T>,
  ): Promise<T> {
    if (parent !== undefined) {
      throw new Error(`dataset "${name}" cannot run inside another dataset`)
    }
    checkDatasetName(name)
    if (datasets.has(name)) {
      throw new Error(`dataset "${name}" already ran in this attempt`)
    }
    datasets.add(name)
    let childId: string
    try {
      childId = await store.openChild(await id, {
        dataset: redactor.text(name),
        attempt: scope.attempt,
        startedAt: new Date(),
      })
    } catch (error) {
      datasets.delete(name)
      throw error
    }
    const child = createScopedRunLog(scope, childId, counts)
    const settled = await settle(() => fn(child.log), scope.signal)
    await child.flush()
    await child.close(settled, scope.signal).catch((error: unknown) => {
      logger.error(
        { errorName: errorName(error), runId: childId },
        'run log close failed',
      )
    })
    if (settled.threw) throw settled.error
    return settled.value as T
  }

  return {
    log,
    async flush() {
      while (running.size > 0) await Promise.all(running)
      await writes.tail
    },
    async close(settled, signal) {
      if (parent !== undefined) addCounts(parent, counts)
      const status = closeStatus(settled)
      const error =
        status === 'expired'
          ? {
              name: 'Expired',
              message: redactor.text(reasonMessage(signal.reason)),
            }
          : status === 'failed'
            ? redactor.error(flattenError(settled.error))
            : null
      return store.close(await id, {
        attempt: scope.attempt,
        status,
        finishedAt: new Date(),
        counts: { ...counts },
        sourceVersion: label,
        rawHash,
        error,
      })
    },
  }
}

function isCode(code: unknown): code is string | number {
  return typeof code === 'string' || typeof code === 'number'
}

/**
 * One error with the messages of its causes joined by `: ` and the first
 * `code` of the chain. A wrapper such as drizzle's query error keeps the
 * database's reason and code only in `cause`.
 */
export function flattenError(error: unknown): unknown {
  if (!(error instanceof Error)) return error
  const seen = new Set<unknown>([error])
  let message = error.message
  let code: unknown = (error as { code?: unknown }).code
  let cause = error.cause
  while (cause instanceof Error && !seen.has(cause)) {
    seen.add(cause)
    message += `: ${cause.message}`
    if (!isCode(code)) code = (cause as { code?: unknown }).code
    cause = cause.cause
  }
  return Object.assign(new Error(message), {
    name: error.name,
    ...(isCode(code) && { code }),
  })
}

export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error
}

/** Runs `fn` and records how it settled, reading `signal.aborted` at that moment. */
export async function settle<T>(
  fn: () => T | Promise<T>,
  signal: AbortSignal,
): Promise<Settled & { value: T | undefined }> {
  try {
    const value = await fn()
    return { threw: false, error: undefined, aborted: signal.aborted, value }
  } catch (error) {
    return { threw: true, error, aborted: signal.aborted, value: undefined }
  }
}

export type CreateRunLogOptions = {
  store: RunStore
  /** The run's id, or a promise of it while the run is being opened. */
  runId: string | PromiseLike<string>
  /** One scope per top-level run, shared with its children. */
  redactor: RunRedactor
  logger: Logger
  signal: AbortSignal
  attempt: number
}

export function createRunLog(options: CreateRunLogOptions): RunLogHandle {
  const { runId, ...rest } = options
  return createScopedRunLog(
    { ...rest, writes: { tail: Promise.resolve() }, costKeys: new Set() },
    runId,
    undefined,
  )
}

function off(): never {
  throw new Error('this job has runLog: false')
}

/** The `ctx.run` of a job with `runLog: false`: every call throws. */
export const disabledRunLog: RunLog = {
  event: off,
  count: off,
  setLabel: off,
  setRawHash: off,
  addCost: off,
  dataset: off,
  protect: off,
}
