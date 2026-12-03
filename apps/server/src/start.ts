import {
  ConfigError,
  createLogger,
  findRepoRoot,
  loadConfig,
  loadEnvFile,
  loggerSettings,
  scrubEnvSecrets,
} from '@poe2/core'

export type StartOptions = {
  env: Record<string, string | undefined>
  root?: string | undefined
  destination?: Parameters<typeof createLogger>[1]
  stderr?: (message: string) => void
}

function stackOf(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error)
}

export function start({
  env,
  root = findRepoRoot(),
  destination,
  stderr = console.error,
}: StartOptions): number {
  try {
    const envFile = loadEnvFile(env, root)
    const config = loadConfig(env)
    createLogger(loggerSettings(config), destination).info(
      { envFile: envFile ?? null },
      'started',
    )
    return 0
  } catch (error) {
    if (error instanceof ConfigError) {
      stderr(error.message)
      return 1
    }
    stderr(scrubEnvSecrets(env, stackOf(error)))
    return 1
  }
}
