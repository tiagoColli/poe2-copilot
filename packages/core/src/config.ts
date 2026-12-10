import { z } from 'zod'
import { DEFAULT_MEMORY_MAX_ENTRIES } from './memory.ts'

function splitList(value: string): readonly string[] {
  const items = value
    .split(',')
    .map(item => item.trim())
    .filter(item => item !== '')
  return [...new Set(items)]
}

const postgresUrl = z
  .string()
  .refine(
    value => /^postgres(ql)?:\/\//.test(value) && URL.canParse(value),
    'must be a postgres:// URL',
  )

/** A port number; 0 asks the system for a free one. */
function port(fallback: number) {
  return z
    .string()
    .regex(/^\d{1,5}$/)
    .transform(Number)
    .pipe(z.number().int().max(65535))
    .default(fallback)
}

/** A money amount in US dollars: a positive decimal. */
function dollars(fallback: number) {
  return z
    .string()
    .regex(/^[0-9]+(\.[0-9]+)?$/)
    .transform(Number)
    .pipe(z.number().positive())
    .default(fallback)
}

/** A whole number above zero, read from a string. */
function chatLimit(fallback: number) {
  return z
    .string()
    .regex(/^[0-9]+$/)
    .transform(Number)
    .pipe(z.number().int().positive())
    .default(fallback)
}

const DEFAULT_MODEL = 'anthropic/claude-haiku-5.5'

export const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  DATABASE_URL: postgresUrl.optional(),
  TEST_DATABASE_URL: postgresUrl.optional(),
  HTTP_PORT: port(8787),
  /** Port of the admin API, always on 127.0.0.1. */
  ADMIN_PORT: port(8788),
  /** Port of the chat server (the tools server uses HTTP_PORT). */
  CHAT_PORT: port(8789),
  HTTP_CONTACT: z.union([
    z.email(),
    z.url({ protocol: /^https$/, hostname: z.regexes.domain }),
  ]),
  HTTP_MAX_WAIT_MS: z.coerce.number().int().positive().default(30000),
  JOBS_DISABLED_SCHEDULES: z.string().default('').transform(splitList),
  /** Jobs this process neither schedules nor takes from the queue. */
  JOBS_DISABLED: z.string().default('').transform(splitList),
  RAW_STORE_PATH: z.string().default('data/raw'),
  /**
   * True on a hosted machine. A hosted process refuses any source marked
   * `localOnly`, and the HTTP server requires `SERVER_TOKEN`.
   */
  HOSTED: z.stringbool().default(false),
  /** Bearer token for the hosted HTTP server, such as `openssl rand -hex 32`. */
  SERVER_TOKEN: z
    .string()
    .regex(/^[A-Za-z0-9._~+/=-]{32,}$/, {
      error:
        'must be 32 or more URL-safe characters (A-Z a-z 0-9 . _ ~ + / = -)',
    })
    .optional(),
  /**
   * The user local callers (stdio, local HTTP) act as: the id of a row in
   * `users`. Unset means no user.
   */
  LOCAL_USER_ID: z.uuid().optional(),
  /** Role of `LOCAL_USER_ID`; callers treat unset as `admin`. */
  LOCAL_USER_ROLE: z.enum(['admin', 'member']).optional(),
  /** Google sign-in client of the chat. The five login keys are all required by the chat entry only. */
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  /** Signs and encrypts the chat's sessions, such as `openssl rand -base64 32`. */
  AUTH_SECRET: z
    .string()
    .min(32, { error: 'must be 32 or more characters' })
    .optional(),
  /** Where users reach the chat; the origin the sign-in redirects to. */
  PUBLIC_BASE_URL: z
    .url({ protocol: /^https?$/, error: 'must be an http or https URL' })
    .optional(),
  /** The one email that may sign in with an empty invite list; becomes the first admin. */
  FIRST_ADMIN_EMAIL: z.string().trim().toLowerCase().pipe(z.email()).optional(),
  /** OpenRouter key. Only the chat entry requires it; the worker and the tools server start without it. */
  OPENROUTER_API_KEY: z.string().optional(),
  /** Model of the chat. Default: `DEFAULT_MODEL`. */
  MODEL_CHAT: z.string().default(DEFAULT_MODEL),
  /** Model of conversation titles. Default: `DEFAULT_MODEL`. */
  MODEL_TITLE: z.string().default(DEFAULT_MODEL),
  /** Model of conversation summaries. Default: `DEFAULT_MODEL`. */
  MODEL_SUMMARY: z.string().default(DEFAULT_MODEL),
  /** Model of the memory step. Default: `DEFAULT_MODEL`. */
  MODEL_MEMORY: z.string().default(DEFAULT_MODEL),
  /** How hard the model thinks. */
  MODEL_REASONING_EFFORT: z
    .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh'])
    .default('low'),
  /** The most tokens one model call may write. A call may ask for fewer. */
  MODEL_MAX_OUTPUT_TOKENS: z
    .string()
    .regex(/^[0-9]+$/)
    .transform(Number)
    .pipe(z.number().int().positive())
    .default(4000),
  /** Model calls that may ask for tools in one turn; the next one answers with tools off. */
  CHAT_TOOL_ROUNDS: chatLimit(8),
  /** Model calls in one turn, retries included. Must exceed `CHAT_TOOL_ROUNDS`. */
  CHAT_MODEL_CALLS: chatLimit(10),
  /** Tools running at once within one step. */
  CHAT_TOOL_CONCURRENCY: chatLimit(4),
  /** Longest a `short` tool may run, in ms. */
  CHAT_TOOL_SHORT_TIMEOUT_MS: chatLimit(10000),
  /** Longest a `long` tool may run, in ms. */
  CHAT_TOOL_LONG_TIMEOUT_MS: chatLimit(20000),
  /** Longest a model call may stay silent, in ms. */
  CHAT_MODEL_CALL_TIMEOUT_MS: chatLimit(60000),
  /** Longest a whole turn may take, in ms. Below the `kill_timeout` of `fly.chat.toml`. */
  CHAT_TURN_TIMEOUT_MS: chatLimit(120000),
  /** Times the same tool call (same input) may run in one turn. */
  CHAT_TOOL_ATTEMPTS: chatLimit(2),
  /** Tool failures in one turn after which the model answers with tools off. */
  CHAT_TOOL_FAILURES: chatLimit(3),
  /** What one user may spend on model calls per UTC day, in US dollars. */
  CHAT_SPEND_CAP_DAILY_USD: dollars(1),
  /** What one user may spend on model calls per UTC month, in US dollars. */
  CHAT_SPEND_CAP_MONTHLY_USD: dollars(10),
  /** Messages one user may send per hour. */
  CHAT_MESSAGES_PER_HOUR: chatLimit(60),
  /** Longest a pasted item may be, in characters. */
  CHAT_PASTE_MAX_ITEM_CHARS: chatLimit(8000),
  /** Pasted items one message may hold. */
  CHAT_PASTE_MAX_ITEMS: chatLimit(5),
  /** Prompt tokens of the last model call past which older messages are folded into a summary. */
  CHAT_COMPACT_TOKENS: chatLimit(40000),
  /** User turns past which older messages are folded into a summary. */
  CHAT_COMPACT_TURNS: chatLimit(20),
  /** The newest completed turns that a summary never replaces. */
  CHAT_KEEP_TURNS: chatLimit(6),
  /** Completed turns that must move into the summary for it to be worth a model call. */
  CHAT_COMPACT_MIN_FOLD: chatLimit(3),
  /** Minutes without a message after which the summary job writes a conversation's summary. */
  CHAT_SUMMARY_QUIET_MINUTES: chatLimit(30),
  /** Conversations one run of the summary job may summarise. */
  CHAT_SUMMARY_BATCH: chatLimit(10),
  /** Days after a conversation's newest message when its messages are deleted. */
  CHAT_RETENTION_DAYS: chatLimit(30),
  /** Days past the limit after which a conversation that still has no summary is deleted without one. */
  CHAT_PURGE_GRACE_DAYS: chatLimit(14),
  /** Model of the memory reviewer, a stronger model than `MODEL_MEMORY`. Unset: the automatic memory step is off. */
  MODEL_MEMORY_REVIEW: z.string().optional(),
  /** Proposals one memory review may take from the proposer (1 to 20). */
  MEMORY_MAX_PROPOSALS: chatLimit(5).pipe(z.number().max(20)),
  /** Memory reviews one user may have finished per UTC day; the rest wait. */
  MEMORY_REVIEWS_PER_USER_PER_DAY: chatLimit(5),
  /** Characters of the background block a new chat starts with (1 to 20000). */
  CHAT_SESSION_CONTEXT_CHARS: chatLimit(3000).pipe(z.number().max(20000)),
  /** Memories one user may keep (1 to 100). */
  MEMORY_MAX_ENTRIES: chatLimit(DEFAULT_MEMORY_MAX_ENTRIES).pipe(
    z.number().max(100),
  ),
})

export type Config = z.infer<typeof configSchema>

export const databaseConfigSchema = configSchema.pick({
  NODE_ENV: true,
  LOG_LEVEL: true,
  DATABASE_URL: true,
  TEST_DATABASE_URL: true,
})

export const chatSettingsSchema = configSchema.pick({
  CHAT_COMPACT_TOKENS: true,
  CHAT_COMPACT_TURNS: true,
  CHAT_KEEP_TURNS: true,
  CHAT_COMPACT_MIN_FOLD: true,
})

export type ChatSettings = z.infer<typeof chatSettingsSchema>

/** What the scheduled jobs of the chat read, handed to each handler as `ctx.settings`. */
export const jobSettingsSchema = configSchema.pick({
  CHAT_SUMMARY_QUIET_MINUTES: true,
  CHAT_SUMMARY_BATCH: true,
  CHAT_RETENTION_DAYS: true,
  CHAT_PURGE_GRACE_DAYS: true,
  MODEL_MEMORY_REVIEW: true,
  MEMORY_MAX_PROPOSALS: true,
  MEMORY_REVIEWS_PER_USER_PER_DAY: true,
  MEMORY_MAX_ENTRIES: true,
})

export type JobSettings = z.infer<typeof jobSettingsSchema>

export type DatabaseConfig = z.infer<typeof databaseConfigSchema>

export const rawStoreConfigSchema = configSchema.pick({ RAW_STORE_PATH: true })

export type RawStoreConfig = z.infer<typeof rawStoreConfigSchema>

/** What the admin API needs: no HTTP_CONTACT, since it makes no request to any site. */
export const adminConfigSchema = configSchema.pick({
  NODE_ENV: true,
  LOG_LEVEL: true,
  DATABASE_URL: true,
  TEST_DATABASE_URL: true,
  RAW_STORE_PATH: true,
  ADMIN_PORT: true,
})

export type AdminConfig = z.infer<typeof adminConfigSchema>

/** Every key listed here is redacted from logs, both as a field and by value. */
export const secretKeys = [
  'DATABASE_URL',
  'TEST_DATABASE_URL',
  'SERVER_TOKEN',
  'OPENROUTER_API_KEY',
  'GOOGLE_CLIENT_SECRET',
  'AUTH_SECRET',
] as const satisfies readonly (keyof Config)[]

export type Env = Readonly<Record<string, string | undefined>>

export class ConfigError extends Error {
  override name = 'ConfigError'
}

export function parseConfig<S extends z.ZodType>(
  schema: S,
  env: Env,
): Readonly<z.output<S>> {
  const present = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== ''),
  )
  const result = schema.safeParse(present)
  if (!result.success) {
    const lines = result.error.issues.map(issue => {
      const path = issue.path.map(String).join('.') || '(root)'
      return `  ${path}: ${issue.message}`
    })
    throw new ConfigError(['Invalid configuration:', ...lines].join('\n'))
  }
  return Object.freeze(result.data)
}

/** A hosted server is reached over https, so its public URL must be too. */
function checkHostedUrl(config: Readonly<Config>): void {
  if (
    config.HOSTED &&
    config.PUBLIC_BASE_URL !== undefined &&
    !config.PUBLIC_BASE_URL.startsWith('https://')
  ) {
    throw new ConfigError(
      'Invalid configuration:\n  PUBLIC_BASE_URL: must be an https URL when HOSTED=true',
    )
  }
}

export function loadConfig(env: Env = process.env): Readonly<Config> {
  const config = parseConfig(configSchema, env)
  checkHostedUrl(config)
  return config
}

/**
 * The named keys, each present, or a `ConfigError` naming every missing one.
 * For keys the schema keeps optional because only some entry points need them.
 */
export function requireConfigKeys<K extends keyof Config>(
  config: Readonly<Config>,
  keys: readonly K[],
): { [P in K]-?: NonNullable<Config[P]> } {
  const missing = keys.filter(key => config[key] === undefined)
  if (missing.length > 0) {
    throw new ConfigError(
      [
        'Invalid configuration:',
        ...missing.map(key => `  ${key}: is required`),
      ].join('\n'),
    )
  }
  return Object.fromEntries(keys.map(key => [key, config[key]])) as {
    [P in K]-?: NonNullable<Config[P]>
  }
}

export function loadDatabaseConfig(
  env: Env = process.env,
): Readonly<DatabaseConfig> {
  return parseConfig(databaseConfigSchema, env)
}
