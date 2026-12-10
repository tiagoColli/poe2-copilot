import type { Logger } from '@poe2/core'
import type { TurnRegistry } from './turn-registry.ts'

/** How long a title still being written is waited for at shutdown. */
export const BACKGROUND_WAIT_MS = 2000

type Interrupter = {
  interruptStreamingMessages(): Promise<{ messages: number; toolCalls: number }>
}

/**
 * On start: a message still `streaming` was left by a process that is gone, so
 * no one is writing it. It becomes `interrupted`.
 */
export async function recoverInterruptedTurns(
  system: Interrupter,
  logger: Logger,
): Promise<void> {
  const { messages, toolCalls } = await system.interruptStreamingMessages()
  if (messages > 0 || toolCalls > 0) {
    logger.info({ messages, toolCalls }, 'marked left-over turns interrupted')
  }
}

/**
 * On a shutdown signal: refuse new turns, let the running ones finish within
 * the limit, interrupt the rest (each saves what it has), and give a title
 * still being written a moment. Calling it again returns the same promise.
 */
export function createShutdown({
  registry,
  logger,
}: {
  registry: TurnRegistry
  logger: Logger
}): (limitMs: number) => Promise<void> {
  let shutdown: Promise<void> | undefined
  return limitMs =>
    (shutdown ??= (async () => {
      registry.beginShutdown()
      const remaining = await registry.drain(limitMs)
      if (remaining.length > 0) {
        logger.warn(
          { turns: remaining.length },
          'interrupting turns at shutdown',
        )
        await Promise.all(remaining.map(id => registry.stop(id, 'shutdown')))
      }
      await registry.settleBackground(BACKGROUND_WAIT_MS)
    })())
}
