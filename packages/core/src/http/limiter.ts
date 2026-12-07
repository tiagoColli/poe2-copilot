import { defaultClock, type Clock } from './context.ts'
import { RateLimitWaitError } from './errors.ts'
import {
  parseRateLimitHeaders,
  parseRetryAfter,
  type ResponseHeaders,
  type RuleTuple,
} from './rate-limit-headers.ts'
import type { SourceSettings } from './sources.ts'

export const HEADER_PADDING_MS = 1000
export const DEFAULT_429_BLOCK_MS = 60_000
export const MAX_BLOCK_MS = 24 * 60 * 60 * 1000

export type Window = { hits: number; periodMs: number }

type Hit = { t: number; id?: number; onItsWay?: boolean }

type KeyState = {
  policy: string | undefined
  windows: Window[]
  hits: Hit[]
  blockedUntil: number
}

export type Reserved = {
  id: number
  key: string
  policy: string | undefined
  delayMs: number
}

export type Observation = {
  status: number
  headers: ResponseHeaders
  nowMs: number
}

export type KeySnapshot = {
  policy: string | undefined
  windows: Window[]
  hits: number[]
  blockedUntil: number
}

export type Limiter = {
  reserve(
    source: string,
    endpoint: string,
    remainingMs: number,
    maxWaitMs?: number,
  ): Reserved
  stillValid(reserved: Reserved): boolean
  release(reserved: Reserved): void
  /** Stamps a reserved hit with the time its request was really sent. */
  sent(reserved: Reserved, nowMs: number): void
  observe(
    source: string,
    endpoint: string,
    observation: Observation,
  ): string | undefined
  keyFor(source: string, endpoint: string): string
  snapshot(key: string): KeySnapshot | undefined
}

function staticWindows(rules: readonly RuleTuple[]): Window[] {
  return rules.map(r => ({ hits: r.hits, periodMs: r.periodS * 1000 }))
}

function headerWindow(rule: RuleTuple): Window {
  return {
    hits: rule.hits > 1 ? rule.hits - 1 : rule.hits,
    periodMs: rule.periodS * 1000 + HEADER_PADDING_MS,
  }
}

function longest(windows: readonly Window[]): number {
  return windows.reduce((max, w) => Math.max(max, w.periodMs), 0)
}

function countIn(times: readonly number[], from: number, to: number): number {
  let n = 0
  for (const t of times) if (t > from && t <= to) n++
  return n
}

function timeOf(hit: Hit, now: number): number {
  return hit.onItsWay === true ? Math.max(hit.t, now) : hit.t
}

function freeAt(state: KeyState, start: number, now: number): number {
  const times = state.hits.map(hit => timeOf(hit, now))
  let t = start
  for (;;) {
    let next = t
    for (const w of state.windows) {
      if (w.hits <= 0) continue
      const inWindow = times
        .filter(time => time > t - w.periodMs && time <= t)
        .sort((a, b) => a - b)
      const excess = inWindow.length - w.hits
      if (excess >= 0) {
        next = Math.max(next, (inWindow[excess] ?? t) + w.periodMs)
      }
    }
    if (next === t) return t
    t = next
  }
}

export function createLimiter({
  clock = defaultClock,
  sources,
}: {
  clock?: Clock
  sources: Readonly<Record<string, SourceSettings>>
}): Limiter {
  const states = new Map<string, KeyState>()
  const policies = new Map<string, string>()
  let nextId = 1

  function settings(source: string): SourceSettings {
    const found = sources[source]
    if (found === undefined) throw new Error(`unknown HTTP source: ${source}`)
    return found
  }

  function keyFor(source: string, endpoint: string): string {
    const policy = policies.get(`${source}\u0000${endpoint}`)
    return policy === undefined ? source : `${source}:${policy}`
  }

  function stateOf(source: string, key: string): KeyState {
    let state = states.get(key)
    if (state === undefined) {
      state = {
        policy: undefined,
        windows: staticWindows(settings(source).rules),
        hits: [],
        blockedUntil: 0,
      }
      states.set(key, state)
    }
    return state
  }

  function prune(state: KeyState, now: number) {
    const horizon = now - longest(state.windows)
    state.hits = state.hits.filter(
      hit => hit.onItsWay === true || hit.t > horizon,
    )
  }

  function block(state: KeyState, now: number, ms: number) {
    const until = now + Math.min(ms, MAX_BLOCK_MS)
    state.blockedUntil = Math.max(state.blockedUntil, until)
  }

  return {
    keyFor,

    reserve(source, endpoint, remainingMs, maxWaitMs = remainingMs) {
      const key = keyFor(source, endpoint)
      const state = stateOf(source, key)
      const now = clock.now()
      prune(state, now)
      const latest = state.hits.reduce(
        (max, hit) => Math.max(max, timeOf(hit, now)),
        now,
      )
      const t = freeAt(state, Math.max(state.blockedUntil, latest), now)
      const delayMs = t - now
      if (delayMs > remainingMs) {
        throw new RateLimitWaitError(source, state.policy, delayMs, maxWaitMs)
      }
      const id = nextId++
      state.hits.push({ t, id, onItsWay: true })
      return { id, key, policy: state.policy, delayMs }
    },

    stillValid({ id, key }) {
      const state = states.get(key)
      if (state === undefined) return false
      const now = clock.now()
      if (state.blockedUntil > now) return false
      const others = state.hits
        .filter(hit => hit.id !== id)
        .map(hit => timeOf(hit, now))
        .filter(time => time <= now)
      return state.windows.every(
        w => w.hits <= 0 || countIn(others, now - w.periodMs, now) < w.hits,
      )
    },

    release({ id }) {
      for (const state of states.values()) {
        state.hits = state.hits.filter(hit => hit.id !== id)
      }
    },

    sent({ id }, nowMs) {
      for (const state of states.values()) {
        for (const hit of state.hits) {
          if (hit.id !== id || hit.onItsWay !== true) continue
          hit.t = nowMs
          hit.onItsWay = false
        }
      }
    },

    observe(source, endpoint, { status, headers, nowMs }) {
      const parsed = parseRateLimitHeaders(headers)
      let key = keyFor(source, endpoint)

      if (parsed?.policy !== undefined) {
        const policyKey = `${source}:${parsed.policy}`
        if (!states.has(policyKey)) {
          const from = stateOf(source, key)
          states.set(policyKey, {
            policy: parsed.policy,
            windows: from.windows,
            hits: from.hits.map(hit => ({ ...hit })),
            blockedUntil: from.blockedUntil,
          })
        }
        policies.set(`${source}\u0000${endpoint}`, parsed.policy)
        key = policyKey
      }
      const state = stateOf(source, key)

      if (parsed !== undefined) {
        const windows: Window[] = []
        for (const rule of Object.values(parsed.rules)) {
          windows.push(...rule.limits.map(headerWindow))
          const cap = Math.max(...rule.limits.map(l => l.hits))
          for (const s of rule.state ?? []) {
            const periodMs = s.periodS * 1000 + HEADER_PADDING_MS
            const past = state.hits
              .filter(hit => hit.onItsWay !== true)
              .map(hit => hit.t)
              .filter(time => time <= nowMs)
            const counted = countIn(past, nowMs - periodMs, nowMs)
            const missing = Math.min(s.hits, cap) - counted
            for (let i = 0; i < missing; i++) state.hits.push({ t: nowMs })
            if (s.restrictS > 0) block(state, nowMs, s.restrictS * 1000)
          }
        }
        if (windows.length > 0) state.windows = windows
      }

      if (status === 429) {
        const retryAfter = parseRetryAfter(
          headerValue(headers['retry-after']),
          nowMs,
        )
        block(state, nowMs, retryAfter ?? DEFAULT_429_BLOCK_MS)
      }
      return state.policy
    },

    snapshot(key) {
      const state = states.get(key)
      if (state === undefined) return undefined
      return {
        policy: state.policy,
        windows: state.windows.map(w => ({ ...w })),
        hits: state.hits.map(hit => hit.t).sort((a, b) => a - b),
        blockedUntil: state.blockedUntil,
      }
    },
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}
