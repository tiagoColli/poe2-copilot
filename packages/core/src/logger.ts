import {
  pino,
  type DestinationStream,
  type LevelWithSilent,
  type Logger,
} from 'pino'
import pretty from 'pino-pretty'
import { secretKeys, type Config, type Env } from './config.ts'
import { logContext } from './log-context.ts'

export type { Logger }

export type LoggerSettings = {
  level: LevelWithSilent
  nodeEnv: Config['NODE_ENV']
  secrets: Readonly<Record<string, string | undefined>>
}

const REDACTED = '[REDACTED]'

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function secretForms(value: string): string[] {
  return [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)]
}

export function scrubSecrets(
  values: readonly (string | undefined)[],
): ((line: string) => string) | undefined {
  const forms = new Set(
    values
      .filter((v): v is string => v !== undefined && v !== '')
      .flatMap(secretForms),
  )
  if (forms.size === 0) return undefined
  const ordered = [...forms].sort((a, b) => b.length - a.length)
  const pattern = new RegExp(ordered.map(escapeRegExp).join('|'), 'g')
  return line => line.replace(pattern, REDACTED)
}

export function scrubEnvSecrets(env: Env, text: string): string {
  const scrub = scrubSecrets(secretKeys.map(key => env[key]))
  return scrub ? scrub(text) : text
}

const DB_VALUE_KEYS = new Set([
  'params',
  'query',
  'parameters',
  'detail',
  'where',
])

/**
 * A database error carries the statement's values (Drizzle's message ends in
 * `params: ...`, and `detail` of a pg error holds row values), which can be
 * a user's text. A copy without them is what gets logged; the class, code and
 * stack stay.
 */
export function withoutDbValues(error: unknown, depth = 0): unknown {
  if (!(error instanceof Error) || depth > 5) return error
  const cause = withoutDbValues(error.cause, depth + 1)
  const carries = Object.keys(error).some(key => DB_VALUE_KEYS.has(key))
  const cut = error.message.split('\nparams:')[0] ?? ''
  if (!carries && cause === error.cause && cut === error.message) return error
  const copy = new Error(cut, cause === undefined ? {} : { cause })
  Object.setPrototypeOf(copy, Object.getPrototypeOf(error) as object)
  copy.name = error.name
  if (error.stack !== undefined) {
    copy.stack = error.stack.replace(error.message, cut)
  }
  for (const [key, value] of Object.entries(error) as [string, unknown][]) {
    if (!DB_VALUE_KEYS.has(key)) Object.assign(copy, { [key]: value })
  }
  return copy
}

export function createLogger(
  settings: LoggerSettings,
  destination?: DestinationStream | 1 | 2,
): Logger {
  const keys = Object.keys(settings.secrets)
  const scrub = scrubSecrets(Object.values(settings.secrets))

  const target = destination ?? 1
  const stream =
    settings.nodeEnv === 'development'
      ? pretty({ destination: target, sync: true })
      : typeof target === 'number'
        ? pino.destination({ fd: target, sync: true })
        : target

  return pino(
    {
      level: settings.level,
      mixin: () => ({ ...logContext() }),
      serializers: {
        err: error => pino.stdSerializers.err(withoutDbValues(error) as Error),
      },
      ...(keys.length > 0 && {
        redact: { paths: keys.flatMap(k => [k, `*.${k}`]), censor: REDACTED },
      }),
      ...(scrub && { hooks: { streamWrite: scrub } }),
    },
    stream,
  )
}

type LoggerConfig = Readonly<{
  LOG_LEVEL: LevelWithSilent
  NODE_ENV: Config['NODE_ENV']
}>

type StringKeys<C> = {
  [K in keyof C]-?: C[K] extends string | undefined ? K : never
}[keyof C] &
  string

export function loggerSettings(
  config: Readonly<
    Pick<Config, 'LOG_LEVEL' | 'NODE_ENV' | (typeof secretKeys)[number]>
  >,
): LoggerSettings
export function loggerSettings<C extends LoggerConfig>(
  config: C,
  keys: readonly StringKeys<C>[],
): LoggerSettings
export function loggerSettings(
  config: LoggerConfig & Readonly<Record<string, unknown>>,
  keys: readonly string[] = secretKeys,
): LoggerSettings {
  const secrets: Record<string, string | undefined> = {}
  for (const key of keys) secrets[key] = config[key] as string | undefined
  return { level: config.LOG_LEVEL, nodeEnv: config.NODE_ENV, secrets }
}
