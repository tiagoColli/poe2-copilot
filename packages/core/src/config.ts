import { z } from 'zod'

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
})

export type Config = z.infer<typeof configSchema>

/** Every key listed here is redacted from logs, both as a field and by value. */
export const secretKeys = [
  'DATABASE_URL',
  'TEST_DATABASE_URL',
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
