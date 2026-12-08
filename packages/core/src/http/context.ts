import type { Dispatcher } from 'undici'

export type Clock = {
  now(): number
  sleep(ms: number): Promise<void>
}

export const defaultClock: Clock = {
  now: () => Date.now(),
  sleep: ms =>
    new Promise(resolve => {
      setTimeout(resolve, ms)
    }),
}

export type LogLevel = 'info' | 'warn'

export type CallContext = {
  source: string
  endpoint: string
  method: string
  url: string
  maxWaitMs: number
  waitedMs: number
  attempt: number
  /** `false`: a 429 is not retried. Unset or `true`: a safe method retries. */
  retryOn429?: boolean
  signal?: AbortSignal
  log: (level: LogLevel, fields: Record<string, unknown>) => void
}

export type Poe2DispatchOptions = Dispatcher.DispatchOptions & {
  poe2?: CallContext
}

export function callContext(opts: Dispatcher.DispatchOptions) {
  return (opts as Poe2DispatchOptions).poe2
}
