import { z } from 'zod'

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

export const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  DATABASE_URL: postgresUrl.optional(),
  TEST_DATABASE_URL: postgresUrl.optional(),
  HTTP_PORT: z
    .string()
    .regex(/^\d{1,5}$/)
    .transform(Number)
    .pipe(z.number().int().max(65535))
    .default(8787),
  /** Port of the admin API, always on 127.0.0.1. */
  ADMIN_PORT: z
    .string()
    .regex(/^\d{1,5}$/)
    .transform(Number)
    .pipe(z.number().int().max(65535))
    .default(8788),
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
})

export type Config = z.infer<typeof configSchema>

export const databaseConfigSchema = configSchema.pick({
  NODE_ENV: true,
  LOG_LEVEL: true,
  DATABASE_URL: true,
  TEST_DATABASE_URL: true,
})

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

export function loadConfig(env: Env = process.env): Readonly<Config> {
  return parseConfig(configSchema, env)
}

export function loadDatabaseConfig(
  env: Env = process.env,
): Readonly<DatabaseConfig> {
  return parseConfig(databaseConfigSchema, env)
}
