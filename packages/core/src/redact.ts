import { Buffer } from 'node:buffer'
import { scrubUrl } from './http/url.ts'
import { scrubSecrets } from './logger.ts'

export const PROTECT_WINDOW = 32
export const MAX_TEXT_LENGTH = 2048
export const MAX_VALUE_BYTES = 8192

const MAX_DEPTH = 8
const REDACTED = '[REDACTED]'
const CUT = '…[cut]'
const URL_PATTERN = /https?:\/\/[^\s"'<>`]+/g
const SENSITIVE_KEYS = [
  'password',
  'secret',
  'token',
  'apikey',
  'api_key',
  'authorization',
  'cookie',
]

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

export type RedactedError = { name: string; code?: string; message: string }

export type RunRedactor = {
  /** Secret values, protected text and URL queries become `[REDACTED]`; the result is cut to `MAX_TEXT_LENGTH`. */
  text(text: string): string
  /** A JSON-safe copy with sensitive keys and every string redacted. */
  value(value: unknown): JsonValue
  /** `{ name, code?, message }`, redacted; no stack and no cause. */
  error(error: unknown): RedactedError
  /** Scrubs `text` and any `PROTECT_WINDOW`-char run of it from every later call of this scope. */
  protect(text: string): void
}

export type Redactor = Omit<RunRedactor, 'protect'> & {
  /** A scope whose protected text is dropped with it. */
  forRun(): RunRedactor
}

type Range = [start: number, end: number]

const BASE_A = 0x01000193
const BASE_B = 0x5bd1e995

function power(base: number): number {
  let out = 1
  for (let i = 1; i < PROTECT_WINDOW; i++) out = Math.imul(out, base)
  return out
}

const TOP_A = power(BASE_A)
const TOP_B = power(BASE_B)

function eachWindow(
  text: string,
  visit: (key: number, start: number) => void,
): void {
  let a = 0
  let b = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (i >= PROTECT_WINDOW) {
      const dropped = text.charCodeAt(i - PROTECT_WINDOW)
      a = (a - Math.imul(dropped, TOP_A)) | 0
      b = (b - Math.imul(dropped, TOP_B)) | 0
    }
    a = (Math.imul(a, BASE_A) + code) | 0
    b = (Math.imul(b, BASE_B) + code) | 0
    if (i >= PROTECT_WINDOW - 1) {
      visit((a >>> 0) * 0x200000 + (b >>> 11), i - PROTECT_WINDOW + 1)
    }
  }
}

function protectedText() {
  const windows = new Set<number>()
  const whole = new Set<string>()

  function ranges(text: string): Range[] {
    const found: Range[] = []
    if (windows.size > 0) {
      eachWindow(text, (key, start) => {
        if (windows.has(key)) found.push([start, start + PROTECT_WINDOW])
      })
    }
    for (const short of whole) {
      for (let at = text.indexOf(short); at !== -1;) {
        found.push([at, at + short.length])
        at = text.indexOf(short, at + 1)
      }
    }
    return found
  }

  return {
    add(text: string): void {
      if (text.length < PROTECT_WINDOW) {
        if (text !== '') whole.add(text)
        return
      }
      eachWindow(text, key => windows.add(key))
    },
    scrub(text: string): string {
      if (windows.size === 0 && whole.size === 0) return text
      const found = ranges(text)
      if (found.length === 0) return text
      found.sort((a, b) => a[0] - b[0])
      let out = ''
      let at = 0
      let [start, end] = found[0] as Range
      for (const [s, e] of found.slice(1)) {
        if (s <= end) {
          end = Math.max(end, e)
          continue
        }
        out += text.slice(at, start) + REDACTED
        at = end
        ;[start, end] = [s, e]
      }
      return out + text.slice(at, start) + REDACTED + text.slice(end)
    },
  }
}

function describe(value: unknown): string {
  try {
    return String(value)
  } catch {
    return Object.prototype.toString.call(value)
  }
}

export function createRedactor(
  secrets: Readonly<Record<string, string | undefined>>,
): Redactor {
  const scrubValues = scrubSecrets(Object.values(secrets))
  const sensitiveKeys = new Set([
    ...SENSITIVE_KEYS,
    ...Object.keys(secrets).map(key => key.toLowerCase()),
  ])

  function scope(
    guarded?: ReturnType<typeof protectedText>,
  ): Omit<RunRedactor, 'protect'> {
    function text(input: string): string {
      let out = scrubValues ? scrubValues(input) : input
      if (guarded) out = guarded.scrub(out)
      out = out.replace(URL_PATTERN, url => scrubUrl(url))
      return out.length > MAX_TEXT_LENGTH
        ? out.slice(0, MAX_TEXT_LENGTH) + CUT
        : out
    }

    function error(input: unknown): RedactedError {
      if (!(input instanceof Error)) {
        return { name: 'NonError', message: text(describe(input)) }
      }
      const code: unknown = (input as { code?: unknown }).code
      return {
        name: text(input.name),
        ...((typeof code === 'string' || typeof code === 'number') && {
          code: text(String(code)),
        }),
        message: text(input.message),
      }
    }

    function walk(
      input: unknown,
      depth: number,
      ancestors: object[],
    ): JsonValue | undefined {
      switch (typeof input) {
        case 'string':
          return text(input)
        case 'number':
          return Number.isFinite(input) ? input : null
        case 'boolean':
          return input
        case 'bigint':
          return input.toString()
        case 'undefined':
        case 'function':
        case 'symbol':
          return undefined
      }
      if (input === null || typeof input !== 'object') return null
      if (input instanceof Date) {
        return Number.isNaN(input.getTime()) ? null : input.toISOString()
      }
      if (input instanceof Error) return error(input)
      if (ancestors.includes(input)) return '[Circular]'
      if (depth > MAX_DEPTH) return '[Deep]'
      const toJSON: unknown = (input as { toJSON?: unknown }).toJSON
      if (typeof toJSON === 'function') {
        return walk(toJSON.call(input), depth, ancestors)
      }

      ancestors.push(input)
      try {
        if (Array.isArray(input)) {
          return input.map(item => walk(item, depth + 1, ancestors) ?? null)
        }
        const out: Record<string, JsonValue> = {}
        for (const [key, item] of Object.entries(input)) {
          if (sensitiveKeys.has(key.toLowerCase())) {
            out[text(key)] = REDACTED
            continue
          }
          const copy = walk(item, depth + 1, ancestors)
          if (copy !== undefined) out[text(key)] = copy
        }
        return out
      } finally {
        ancestors.pop()
      }
    }

    function value(input: unknown): JsonValue {
      const copy = walk(input, 1, []) ?? null
      const bytes = Buffer.byteLength(JSON.stringify(copy))
      return bytes > MAX_VALUE_BYTES ? { truncated: true, bytes } : copy
    }

    return { text, value, error }
  }

  return {
    ...scope(),
    forRun() {
      const guarded = protectedText()
      return {
        ...scope(guarded),
        protect: text => {
          guarded.add(text)
        },
      }
    },
  }
}
