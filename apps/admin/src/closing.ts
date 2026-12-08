import type { Logger } from '@poe2/core'

/** Runs every closer, even after one fails, then rethrows the first error. */
export async function closeAll(
  closers: readonly (() => Promise<void>)[],
): Promise<void> {
  const failures: unknown[] = []
  for (const close of closers) {
    try {
      await close()
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) throw failures[0]
}

const TIMED_OUT = Symbol('timed out')

/** Waits for `close` at most `timeoutMs`, then logs and moves on. */
export async function closeWithin(
  close: () => Promise<void>,
  timeoutMs: number,
  logger: Logger | undefined,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<typeof TIMED_OUT>(resolve => {
    timer = setTimeout(() => {
      resolve(TIMED_OUT)
    }, timeoutMs)
  })
  try {
    if ((await Promise.race([close(), timeout])) === TIMED_OUT) {
      logger?.warn({ timeoutMs }, 'database pool close timed out')
    }
  } finally {
    clearTimeout(timer)
  }
}
