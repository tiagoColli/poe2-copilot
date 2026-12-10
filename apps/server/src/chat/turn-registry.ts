import type { StopReason, TurnControl } from './turn-control.ts'

/** How long a stop waits for the turn's final save. */
export const STOP_WAIT_MS = 5000

export type ClaimResult =
  | { ok: true; turn: ClaimedTurn }
  | {
      ok: false
      reason: 'busy' | 'shutting_down' | 'too_many_turns' | 'user_refused'
    }

/** The most turns one user runs at once, across conversations. */
export const MAX_TURNS_PER_USER = 2

/** What the code that runs a claimed turn holds. */
export type ClaimedTurn = {
  /** Aborts when the turn is stopped, for any reason. */
  signal: AbortSignal
  stopReason(): StopReason | undefined
  /** Ties the slot to a message, so a stop can name the answer it means. */
  setMessageId(id: string): void
  /** Frees the slot; call it once the turn's final save is done. */
  release(): void
}

type Entry = {
  userId: string | undefined
  controller: AbortController
  reason: StopReason | undefined
  messageId: string | undefined
  settled: Promise<void>
  settle: () => void
}

function pause(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms).unref()
  })
}

/**
 * The running turns of this process, one per conversation. The chat runs as
 * one process (one machine): a second process would not see these turns, so
 * the one-turn rule and the shutdown drain are right only while it stays so.
 */
export function createTurnRegistry(
  options: { stopWaitMs?: number; maxTurnsPerUser?: number } = {},
): TurnControl & {
  /** `userId` bounds the user's turns in flight; without it the turn is not counted. */
  claim(conversationId: string, userId?: string): ClaimResult
  /** Refuses every later claim of this user (the user is being deleted). */
  refuseUser(userId: string): void
  allowUser(userId: string): void
  /**
   * Runs `task` after the user's earlier serialised tasks, so a check and the
   * write it guards (the message limit) cannot interleave between requests.
   */
  serialise<T>(userId: string, task: () => Promise<T>): Promise<T>
  /** True when this conversation's running turn is the one writing `messageId`. */
  isTurnOf(conversationId: string, messageId: string): boolean
  beginShutdown(): void
  isShuttingDown(): boolean
  /** Resolves when every turn has ended or the limit passes; answers the ids still running. */
  drain(limitMs: number): Promise<string[]>
  running(): string[]
  /** Keeps a background task (a title) in sight so a shutdown can wait for it a moment. */
  track(task: Promise<unknown>): void
  /** Resolves when the tracked tasks have settled or the wait passes. */
  settleBackground(waitMs: number): Promise<void>
} {
  const stopWaitMs = options.stopWaitMs ?? STOP_WAIT_MS
  const maxTurnsPerUser = options.maxTurnsPerUser ?? MAX_TURNS_PER_USER
  const entries = new Map<string, Entry>()
  const refused = new Set<string>()
  const queues = new Map<string, Promise<unknown>>()
  let shuttingDown = false
  const background = new Set<Promise<unknown>>()

  return {
    claim(conversationId, userId) {
      if (shuttingDown) return { ok: false, reason: 'shutting_down' }
      if (userId !== undefined && refused.has(userId)) {
        return { ok: false, reason: 'user_refused' }
      }
      if (entries.has(conversationId)) return { ok: false, reason: 'busy' }
      if (
        userId !== undefined &&
        [...entries.values()].filter(entry => entry.userId === userId).length >=
          maxTurnsPerUser
      ) {
        return { ok: false, reason: 'too_many_turns' }
      }
      let settle: () => void = () => undefined
      const settled = new Promise<void>(resolve => {
        settle = resolve
      })
      const entry: Entry = {
        userId,
        controller: new AbortController(),
        reason: undefined,
        messageId: undefined,
        settled,
        settle,
      }
      entries.set(conversationId, entry)
      return {
        ok: true,
        turn: {
          signal: entry.controller.signal,
          stopReason: () => entry.reason,
          setMessageId: id => {
            entry.messageId = id
          },
          release: () => {
            if (entries.get(conversationId) === entry) {
              entries.delete(conversationId)
            }
            entry.settle()
          },
        },
      }
    },

    refuseUser: userId => {
      refused.add(userId)
    },

    allowUser: userId => {
      refused.delete(userId)
    },

    serialise(userId, task) {
      const run = (queues.get(userId) ?? Promise.resolve()).then(task, task)
      const tail = run.then(
        () => undefined,
        () => undefined,
      )
      queues.set(userId, tail)
      void tail.then(() => {
        if (queues.get(userId) === tail) queues.delete(userId)
      })
      return run
    },

    isRunning: conversationId => entries.has(conversationId),

    isTurnOf: (conversationId, messageId) =>
      entries.get(conversationId)?.messageId === messageId,

    async stop(conversationId, reason = 'user') {
      const entry = entries.get(conversationId)
      if (entry === undefined) return false
      const first = entry.reason === undefined
      if (first) {
        entry.reason = reason
        entry.controller.abort()
      }
      await Promise.race([entry.settled, pause(stopWaitMs)])
      return first
    },

    beginShutdown() {
      shuttingDown = true
    },

    isShuttingDown: () => shuttingDown,

    async drain(limitMs) {
      const pending = [...entries.values()].map(entry => entry.settled)
      if (pending.length === 0) return []
      await Promise.race([Promise.all(pending), pause(limitMs)])
      return [...entries.keys()]
    },

    running: () => [...entries.keys()],

    track(task) {
      const tracked = task.then(
        () => undefined,
        () => undefined,
      )
      background.add(tracked)
      void tracked.then(() => background.delete(tracked))
    },

    async settleBackground(waitMs) {
      if (background.size === 0) return
      await Promise.race([Promise.all([...background]), pause(waitMs)])
    },
  }
}

export type TurnRegistry = ReturnType<typeof createTurnRegistry>
