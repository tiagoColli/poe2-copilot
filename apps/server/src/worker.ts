import {
  ConfigError,
  createFileBlobBackend,
  createLogger,
  createRedactor,
  findRepoRoot,
  loadConfig,
  loadEnvFile,
  loggerSettings,
  resolveRawStoreRoot,
  scrubEnvSecrets,
} from '@poe2/core'
import { createRawStore, createRunStore, type Db } from '@poe2/db'
import type { Bound } from '@poe2/model'
import {
  jobs as defaultJobs,
  startJobRunner as defaultStartJobRunner,
  type JobList,
} from '@poe2/jobs'
import { rawRegistry } from '@poe2/sources'
import {
  closeAll,
  closeOnFailure,
  createRuntime as defaultCreateRuntime,
} from './runtime.ts'

/**
 * The model client for jobs, bound to the system recorder. Loaded on demand:
 * without a key the worker never loads the AI SDK.
 */
async function bindJobModel(
  options: Pick<
    Parameters<typeof import('@poe2/model').createModelClient>[0],
    'config' | 'logger' | 'sources'
  > & { db: Db },
): Promise<Bound> {
  const [{ createModelClient }, { createModelCallRecorder }] =
    await Promise.all([import('@poe2/model'), import('@poe2/db/system')])
  const { db, ...rest } = options
  return createModelClient(rest).bind({ record: createModelCallRecorder(db) })
}

/** How long one statement of a job may run before Postgres cancels it. */
export const JOB_DB_STATEMENT_TIMEOUT_MS = 60_000

export type WorkerOptions = {
  env: Record<string, string | undefined>
  root?: string | undefined
  destination?: Parameters<typeof createLogger>[1]
  stderr?: (message: string) => void
  jobs?: JobList
  schema?: string
  /** Builds the HTTP client, the sources and the database handle. */
  createRuntime?: typeof defaultCreateRuntime
  /** Starts pg-boss with the jobs and the runtime every handler gets. */
  startJobRunner?: typeof defaultStartJobRunner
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
  createRuntime = defaultCreateRuntime,
  startJobRunner = defaultStartJobRunner,
}: WorkerOptions): Promise<WorkerResult> {
  try {
    const envFile = loadEnvFile(env, root) ?? null
    const config = loadConfig(env)
    const url = config.DATABASE_URL
    if (url === undefined) {
      throw new ConfigError('DATABASE_URL is required to run the job worker')
    }
    const rawRoot = resolveRawStoreRoot(config.RAW_STORE_PATH, {
      repoRoot: root,
    })
    const settings = loggerSettings(config)
    const logger = createLogger(settings, destination)
    const runtime = createRuntime({
      config,
      logger,
      dbStatementTimeoutMs: JOB_DB_STATEMENT_TIMEOUT_MS,
    })
    return await closeOnFailure(runtime, async () => {
      const { http, sources, db } = runtime
      if (db === undefined) {
        throw new Error('the worker runtime was built without a database')
      }
      const rawStore = createRawStore({
        db,
        backend: createFileBlobBackend(rawRoot),
        registry: rawRegistry,
      })
      const model =
        config.OPENROUTER_API_KEY === undefined
          ? undefined
          : await bindJobModel({ config, logger, sources, db })
      const runner = await startJobRunner({
        url,
        jobs,
        disabledSchedules: config.JOBS_DISABLED_SCHEDULES,
        disabledJobs: config.JOBS_DISABLED,
        logger,
        runtime: {
          http,
          sources,
          db,
          rawStore,
          runStore: createRunStore(db),
          redactor: createRedactor(settings.secrets),
          ...(model === undefined ? {} : { model }),
          settings: {
            CHAT_SUMMARY_QUIET_MINUTES: config.CHAT_SUMMARY_QUIET_MINUTES,
            CHAT_SUMMARY_BATCH: config.CHAT_SUMMARY_BATCH,
            CHAT_RETENTION_DAYS: config.CHAT_RETENTION_DAYS,
            CHAT_PURGE_GRACE_DAYS: config.CHAT_PURGE_GRACE_DAYS,
            MEMORY_MAX_PROPOSALS: config.MEMORY_MAX_PROPOSALS,
            MEMORY_REVIEWS_PER_USER_PER_DAY:
              config.MEMORY_REVIEWS_PER_USER_PER_DAY,
            MEMORY_MAX_ENTRIES: config.MEMORY_MAX_ENTRIES,
            ...(config.MODEL_MEMORY_REVIEW !== undefined && {
              MODEL_MEMORY_REVIEW: config.MODEL_MEMORY_REVIEW,
            }),
          },
        },
        ...(schema === undefined ? {} : { schema }),
      })
      try {
        logger.info(
          {
            envFile,
            jobs: jobs.list().map(job => job.name),
            cache: runtime.cacheStore,
            hosted: config.HOSTED,
          },
          'worker started',
        )
      } catch (error) {
        await runner.stop()
        throw error
      }
      let closing: Promise<void> | undefined
      const close = () =>
        (closing ??= closeAll([() => runner.stop(), () => runtime.close()]))
      return { code: 0 as const, close }
    })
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
