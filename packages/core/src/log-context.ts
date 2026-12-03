import { AsyncLocalStorage } from 'node:async_hooks'

export type LogContext = { requestId?: string; jobId?: string }

const storage = new AsyncLocalStorage<LogContext>()

export function logContext(): LogContext {
  return storage.getStore() ?? {}
}

export function withLogContext<T>(ctx: LogContext, fn: () => T): T {
  const merged: LogContext = { ...logContext() }
  if (ctx.requestId !== undefined) merged.requestId = ctx.requestId
  if (ctx.jobId !== undefined) merged.jobId = ctx.jobId
  return storage.run(merged, fn)
}
