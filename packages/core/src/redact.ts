import { Buffer } from 'node:buffer'
import { scrubUrl } from './http/url.ts'
import { scrubSecrets } from './logger.ts'

export const PROTECT_WINDOW = 32
export const MIN_PROTECT_LENGTH = 8
export const MAX_SHORT_PROTECTS = 1000
/** A memory ceiling: each protected char costs about 37 bytes of heap for the run, up to about 74 when its JSON-escaped form differs. */
export const MAX_PROTECTED_CHARS = 2_000_000
export const MAX_TEXT_LENGTH = 2048
export const MAX_VALUE_BYTES = 8192

const MAX_DEPTH = 8
const REDACTED = '[REDACTED]'
const UNREDACTABLE = '[unredactable]'
const CUT = '…[cut]'
const URL_PATTERN = /[a-z][a-z0-9+.-]{0,31}:\/\/[^\s"'<>`]+/gi
const URL_TAIL_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?'])
const URL_CLOSERS = new Map([
  [')', '('],
  [']', '['],
  ['}', '{'],
])
const SENSITIVE_WORDS = [
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'authorization',
  'cookie',
  'privatekey',
  'credential',
  'sessionid',
]
const COUNT_KEY = /(tokens|tokencount)$/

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
  /**
   * Scrubs `text`, its JSON-escaped form and any `PROTECT_WINDOW`-char run of
   * either from every later call of this scope. Not caught: a run shorter than
   * the window, and text split across several strings. A text under
   * `MIN_PROTECT_LENGTH` is ignored; more than `MAX_SHORT_PROTECTS` texts under
   * the window or `MAX_PROTECTED_CHARS` in all throw a `RangeError`.
   */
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

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function normalKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function protectedText() {
  const windows = new Set<number>()
  const whole = new Set<string>()
  let total = 0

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
    add(text: unknown): void {
      if (typeof text !== 'string' || text.length < MIN_PROTECT_LENGTH) return
      if (total + text.length > MAX_PROTECTED_CHARS) {
        throw new RangeError(
          `protected text over ${String(MAX_PROTECTED_CHARS)} characters in one run`,
        )
      }
      const forms = new Set([text, JSON.stringify(text).slice(1, -1)])
      const short = [...forms].filter(
        form => form.length < PROTECT_WINDOW && !whole.has(form),
      )
      if (whole.size + short.length > MAX_SHORT_PROTECTS) {
        throw new RangeError(
          `more than ${String(MAX_SHORT_PROTECTS)} short protected texts in one run`,
        )
      }
      total += text.length
      for (const form of forms) {
        if (form.length < PROTECT_WINDOW) whole.add(form)
        else eachWindow(form, key => windows.add(key))
      }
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

function scrubQuery(search: string): string {
  const query = search
    .slice(1)
    .split('&')
    .filter(part => part !== '')
    .map(part => {
      const eq = part.indexOf('=')
      return eq === -1 ? part : `${part.slice(0, eq)}=${REDACTED}`
    })
    .join('&')
  return query === '' ? '' : `?${query}`
}

type KeyRule = 'secret' | 'count' | 'plain'

function countOf(text: string, char: string): number {
  let count = 0
  for (const c of text) if (c === char) count++
  return count
}

function urlEnd(match: string): number {
  const unmatched = new Map(
    [...URL_CLOSERS].map(([close, open]) => [
      close,
      countOf(match, close) - countOf(match, open),
    ]),
  )
  let end = match.length
  while (end > 0) {
    const c = match.charAt(end - 1)
    if (c === '\\' || URL_TAIL_PUNCTUATION.has(c)) {
      end -= 1
    } else if ('nrt'.includes(c) && match.charAt(end - 2) === '\\') {
      end -= 2
    } else if ((unmatched.get(c) ?? 0) > 0) {
      unmatched.set(c, (unmatched.get(c) ?? 0) - 1)
      end -= 1
    } else {
      break
    }
  }
  return end
}

function scrubAnyUrl(url: string): string {
  const parsed = URL.parse(url)
  if (parsed === null) return '[invalid url]'
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    return scrubUrl(parsed)
  }
  return `${parsed.protocol}//${parsed.host}${parsed.pathname}${scrubQuery(parsed.search)}`
}

function setField(
  out: Record<string, JsonValue>,
  key: string,
  value: JsonValue,
): void {
  if (key === '__proto__') {
    Object.defineProperty(out, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  } else {
    out[key] = value
  }
}

function describe(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return String(value)
  } catch {
    try {
      return Object.prototype.toString.call(value)
    } catch {
      return UNREDACTABLE
    }
  }
}

export function createRedactor(
  secrets: Readonly<Record<string, string | undefined>>,
): Redactor {
  const scrubValues = scrubSecrets(Object.values(secrets))
  const secretNames = new Set(Object.keys(secrets).map(normalKey))

  function strictest(...keys: unknown[]): KeyRule {
    const rules = keys.flatMap(key => {
      const name: unknown = key instanceof String ? key.valueOf() : key
      return typeof name === 'string' ? [keyRule(name)] : []
    })
    if (rules.includes('secret')) return 'secret'
    return rules.includes('count') ? 'count' : 'plain'
  }

  function keyRule(key: string): KeyRule {
    const name = normalKey(key)
    if (secretNames.has(name)) return 'secret'
    if (!SENSITIVE_WORDS.some(word => name.includes(word))) return 'plain'
    return COUNT_KEY.test(name) ? 'count' : 'secret'
  }

  function scope(
    guarded?: ReturnType<typeof protectedText>,
  ): Omit<RunRedactor, 'protect'> {
    function text(input: string): string {
      let out = describe(input)
      if (scrubValues) out = scrubValues(out)
      if (guarded) out = guarded.scrub(out)
      out = out.replace(URL_PATTERN, match => {
        const end = urlEnd(match)
        return scrubAnyUrl(match.slice(0, end)) + match.slice(end)
      })
      if (out.length > MAX_TEXT_LENGTH) {
        const end = isHighSurrogate(out.charCodeAt(MAX_TEXT_LENGTH - 1))
          ? MAX_TEXT_LENGTH - 1
          : MAX_TEXT_LENGTH
        out = out.slice(0, end) + CUT
      }
      return out.replaceAll('\u0000', '\uFFFD').toWellFormed()
    }

    function error(input: unknown): RedactedError {
      try {
        if (!(input instanceof Error)) {
          const message =
            typeof input === 'object' && input !== null
              ? JSON.stringify(value(input))
              : describe(input)
          return { name: 'NonError', message: text(message) }
        }
        const code: unknown = (input as { code?: unknown }).code
        return {
          name: text(input.name),
          ...((typeof code === 'string' || typeof code === 'number') && {
            code: text(String(code)),
          }),
          message: text(input.message),
        }
      } catch {
        return { name: 'NonError', message: UNREDACTABLE }
      }
    }

    function fields(
      entries: [key: string, read: () => unknown][],
      depth: number,
      ancestors: object[],
    ): JsonValue {
      const out: Record<string, JsonValue> = {}
      for (const [key, read] of entries) {
        const copy = keyed(keyRule(key), read, depth, ancestors)
        if (copy !== undefined) setField(out, text(key), copy)
      }
      return out
    }

    function keyed(
      rule: KeyRule,
      read: () => unknown,
      depth: number,
      ancestors: object[],
    ): JsonValue | undefined {
      if (rule === 'secret') return REDACTED
      let value: unknown
      try {
        value = read()
      } catch {
        return UNREDACTABLE
      }
      if (rule === 'count') {
        if (value === undefined || value === null) return value
        return typeof value === 'number' && Number.isFinite(value)
          ? value
          : REDACTED
      }
      try {
        return walk(value, depth + 1, ancestors)
      } catch {
        return UNREDACTABLE
      }
    }

    function walkObject(
      input: object,
      depth: number,
      ancestors: object[],
      viaToJSON: boolean,
    ): JsonValue | undefined {
      if (input instanceof Date) {
        return Number.isNaN(input.getTime()) ? null : input.toISOString()
      }
      if (input instanceof Error) return error(input)
      if (ArrayBuffer.isView(input) || input instanceof ArrayBuffer) {
        return `[binary ${String(input.byteLength)} bytes]`
      }
      if (
        input instanceof String ||
        input instanceof Number ||
        input instanceof Boolean
      ) {
        return walk(input.valueOf(), depth, ancestors)
      }
      if (ancestors.includes(input)) return '[Circular]'
      if (depth > MAX_DEPTH) return '[Deep]'
      if (!viaToJSON) {
        const toJSON: unknown = (input as { toJSON?: unknown }).toJSON
        if (typeof toJSON === 'function') {
          return walk(toJSON.call(input), depth, ancestors, true)
        }
      }

      ancestors.push(input)
      try {
        if (input instanceof Map) {
          const entries = [...(input as Map<unknown, unknown>).entries()]
          if (entries.every(([key]) => typeof key === 'string')) {
            return fields(
              entries.map(([key, item]) => [key as string, () => item]),
              depth,
              ancestors,
            )
          }
          return entries.map(([key, item]) => {
            const copy = walk(key, depth + 1, ancestors) ?? null
            return [
              copy,
              keyed(strictest(key, copy), () => item, depth, ancestors) ?? null,
            ]
          })
        }
        if (input instanceof Set) {
          return [...(input as Set<unknown>)].map(
            item => walk(item, depth + 1, ancestors) ?? null,
          )
        }
        if (Array.isArray(input)) {
          return input.map(item => walk(item, depth + 1, ancestors) ?? null)
        }
        const record = input as Record<string, unknown>
        return fields(
          Object.keys(record).map(key => [key, () => record[key]]),
          depth,
          ancestors,
        )
      } finally {
        ancestors.pop()
      }
    }

    function walk(
      input: unknown,
      depth: number,
      ancestors: object[],
      viaToJSON = false,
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
      try {
        return walkObject(input, depth, ancestors, viaToJSON)
      } catch {
        return UNREDACTABLE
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
