import type { Clock } from './context.ts'

export type ManualClock = Clock & {
  advanceTo(ms: number): void
  sleepers(): number[]
}

export function manualClock(startMs = 0): ManualClock {
  let now = startMs
  let waiting: { due: number; wake: () => void }[] = []

  return {
    now: () => now,
    sleep(ms) {
      return new Promise<void>(resolve => {
        waiting.push({ due: now + ms, wake: resolve })
      })
    },
    advanceTo(ms) {
      if (ms < now) throw new Error('the manual clock only moves forward')
      now = ms
      const due = waiting.filter(sleeper => sleeper.due <= ms)
      waiting = waiting.filter(sleeper => sleeper.due > ms)
      for (const sleeper of due.sort((a, b) => a.due - b.due)) sleeper.wake()
    },
    sleepers: () => waiting.map(sleeper => sleeper.due).sort((a, b) => a - b),
  }
}
