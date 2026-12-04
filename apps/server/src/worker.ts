import {
  ConfigError,
  createLogger,
  findRepoRoot,
  loadConfig,
  loadEnvFile,
  loggerSettings,
  scrubEnvSecrets,
} from '@poe2/core'
import { jobs as defaultJobs, startJobRunner, type JobList } from '@poe2/jobs'

export type WorkerOptions = {
  env: Record<string, string | undefined>
  root?: string | undefined
  destination?: Parameters<typeof createLogger>[1]
  stderr?: (message: string) => void
  jobs?: JobList
  schema?: string
}

export type WorkerResult = { code: 1 } | { code: 0; close: () => Promise<void> }

function stackOf(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error)
}

export async function startWorker({
  env,
  root = findRepoRoot(),
  destination,
  stderr = console.error,
  jobs = defaultJobs,
  schema,
}: WorkerOptions): Promise<WorkerResult> {
  try {
    const envFile = loadEnvFile(env, root) ?? null
    const config = loadConfig(env)
    const url = config.DATABASE_URL
    if (url === undefined) {
      throw new ConfigError('DATABASE_URL is required to run the job worker')
    }
    const logger = createLogger(loggerSettings(config), destination)
    const runner = await startJobRunner({
      url,
      jobs,
      disabledSchedules: config.JOBS_DISABLED_SCHEDULES,
      logger,
      ...(schema === undefined ? {} : { schema }),
    })
    try {
      logger.info(
        { envFile, jobs: jobs.list().map(job => job.name) },
        'worker started',
      )
    } catch (error) {
      await runner.stop()
      throw error
    }
    return { code: 0, close: runner.stop }
  } catch (error) {
    stderr(
      error instanceof ConfigError
        ? error.message
        : scrubEnvSecrets(env, stackOf(error)),
    )
    return { code: 1 }
  }
}

export async function main(): Promise<void> {
  const result = await startWorker({ env: process.env })
  if (result.code !== 0) {
    process.exitCode = result.code
    return
  }
  const stop = () => {
    result.close().catch((error: unknown) => {
      console.error(scrubEnvSecrets(process.env, stackOf(error)))
      process.exitCode = 1
    })
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
