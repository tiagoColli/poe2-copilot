import { randomUUID } from 'node:crypto'
import {
  alreadyAtMessage,
  closedAgainMessage,
  lateCloseMessage,
  queuedRunExpiry,
  queuedTwiceMessage,
  RunLogError,
  ZERO_COUNTS,
  type RunEventInput,
  type RunEventRecord,
  type RunRecord,
  type RunStore,
} from './run-store.ts'

const RESET = {
  status: 'running',
  finishedAt: null,
  ...ZERO_COUNTS,
  sourceVersion: null,
  rawHash: null,
  error: null,
} as const

function settle<T>(fn: () => T): Promise<T> {
  return new Promise<T>(resolve => {
    resolve(fn())
  })
}

function copy<T>(value: T): T {
  return structuredClone(value)
}

type ResumeAt = { attempt: number; expiresAt: Date; startedAt: Date }

export type MemoryRunStore = RunStore & {
  /** Every run, oldest first. */
  runs(): RunRecord[]
}

export function createMemoryRunStore(): MemoryRunStore {
  const runs = new Map<string, RunRecord>()
  const events: RunEventRecord[] = []

  function find(where: (run: RunRecord) => boolean): RunRecord | undefined {
    return [...runs.values()].find(where)
  }

  function addEvent(runId: string, input: RunEventInput): Promise<void> {
    if (!runs.has(runId)) {
      return Promise.reject(new RunLogError(`run ${runId} not found`))
    }
    events.push({
      id: randomUUID(),
      runId,
      time: new Date(input.time),
      level: input.level,
      step: input.step,
      message: input.message,
      data: input.data === undefined ? null : copy(input.data),
    })
    return Promise.resolve()
  }

  function resume(
    run: RunRecord,
    { attempt, expiresAt, startedAt }: ResumeAt,
  ): string {
    if (run.attempt >= attempt) {
      throw new RunLogError(alreadyAtMessage(run.id, run.attempt))
    }
    Object.assign(run, RESET, {
      attempt,
      expiresAt: new Date(expiresAt),
      startedAt: new Date(run.attempt === 0 ? startedAt : run.startedAt),
    })
    return run.id
  }

  return {
    queue: input =>
      settle(() => {
        if (find(run => run.jobId === input.jobId)) {
          throw new RunLogError(queuedTwiceMessage(input.jobId))
        }
        const id = randomUUID()
        runs.set(id, {
          id,
          parentRunId: null,
          jobId: input.jobId,
          job: input.job,
          source: input.source,
          dataset: input.dataset,
          trigger: input.trigger,
          startedBy: input.startedBy,
          params: copy(input.params) ?? {},
          ...RESET,
          status: 'queued',
          attempt: 0,
          startedAt: new Date(input.startedAt),
          expiresAt: queuedRunExpiry(input.startedAt),
          cost: {},
          runKey: input.runKey,
        })
        return id
      }),

    open: input =>
      settle(() => {
        const existing = find(run => run.jobId === input.jobId)
        if (existing) {
          return resume(existing, input)
        }
        const id = randomUUID()
        runs.set(id, {
          id,
          parentRunId: null,
          jobId: input.jobId,
          job: input.job,
          source: input.source,
          dataset: input.dataset,
          trigger: input.trigger,
          startedBy: input.startedBy,
          params: copy(input.params) ?? {},
          ...RESET,
          attempt: input.attempt,
          startedAt: new Date(input.startedAt),
          expiresAt: new Date(input.expiresAt),
          cost: {},
          runKey: null,
        })
        return id
      }),

    openChild: (parentId, child) =>
      settle(() => {
        const parent = runs.get(parentId)
        if (parent === undefined) {
          throw new RunLogError(`run ${parentId} not found`)
        }
        const existing = find(
          run => run.parentRunId === parentId && run.dataset === child.dataset,
        )
        if (existing) {
          return resume(existing, {
            attempt: child.attempt,
            expiresAt: parent.expiresAt,
            startedAt: child.startedAt,
          })
        }
        const id = randomUUID()
        runs.set(id, {
          id,
          parentRunId: parentId,
          jobId: null,
          job: parent.job,
          source: parent.source,
          dataset: child.dataset,
          trigger: parent.trigger,
          startedBy: parent.startedBy,
          params: {},
          ...RESET,
          attempt: child.attempt,
          startedAt: new Date(child.startedAt),
          expiresAt: new Date(parent.expiresAt),
          cost: {},
          runKey: null,
        })
        return id
      }),

    async close(runId, close) {
      const run = runs.get(runId)
      if (run?.attempt === close.attempt && run.status === 'running') {
        Object.assign(run, {
          status: close.status,
          finishedAt: new Date(close.finishedAt),
          ...close.counts,
          sourceVersion: close.sourceVersion,
          rawHash: close.rawHash,
          error: copy(close.error) ?? null,
        })
        return true
      }
      await addEvent(runId, {
        time: close.finishedAt,
        level: 'warn',
        step: 'run',
        message:
          run?.attempt === close.attempt
            ? closedAgainMessage(close.attempt, close.status)
            : lateCloseMessage(close.attempt, close.status),
      })
      return false
    },

    event: addEvent,

    addCost(runId, cost) {
      const run = runs.get(runId)
      const parent =
        run?.parentRunId == null ? undefined : runs.get(run.parentRunId)
      for (const target of [run, parent]) {
        if (target === undefined) continue
        for (const [key, amount] of Object.entries(cost)) {
          target.cost[key] = (target.cost[key] ?? 0) + amount
        }
      }
      return Promise.resolve()
    },

    get(runId) {
      const run = runs.get(runId)
      if (run === undefined) return Promise.resolve(undefined)
      const own = events
        .filter(e => e.runId === runId)
        .sort((a, b) => a.time.getTime() - b.time.getTime())
        .map(copy)
      return Promise.resolve({ run: copy(run), events: own })
    },

    runs: () => [...runs.values()].map(copy),
  }
}
