import { parseArgs } from 'node:util'
import {
  ConfigError,
  createLogger,
  createRedactor,
  findRepoRoot,
  loadDatabaseConfig,
  loadEnvFile,
  loggerSettings,
  scrubEnvSecrets,
  secretKeys,
} from '@poe2/core'
import { createDb, JOB_SCHEMA, type RunView } from '@poe2/db'
import { createJobControl, type RunStatusView } from './control.ts'
import { jobs as shippedJobs } from './index.ts'
import type { JobInfo, JobList } from './list.ts'

export const usage =
  'usage: pnpm job list\n' +
  '       pnpm job run <name> [--data <json>]\n' +
  '       pnpm job status <run id>'

export const QUEUED_HINT =
  'no worker has taken it yet: start `pnpm worker`, or use `ENV_FILE=.env.shared` for the hosted worker'

const CONNECT_TIMEOUT_MS = 5000

export function startedBy(
  env: Record<string, string | undefined>,
): string | null {
  return env.USER || env.USERNAME || null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export class UsageError extends Error {
  override name = 'UsageError'
}

export type JobArgs =
  | { command: 'list' }
  | { command: 'run'; name: string; data: unknown }
  | { command: 'status'; runId: string }

function parseData(text: string | undefined): unknown {
  if (text === undefined) return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new UsageError('--data is not JSON')
  }
}

export function parseJobArgs(argv: readonly string[]): JobArgs {
  let parsed: { values: { data?: string }; positionals: string[] }
  try {
    parsed = parseArgs({
      args: [...argv],
      options: { data: { type: 'string' } },
      allowPositionals: true,
    })
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error))
  }
  const [command, ...rest] = parsed.positionals
  const data = parsed.values.data
  if (command !== 'run' && data !== undefined) {
    throw new UsageError('--data is only for run')
  }
  switch (command) {
    case 'list':
      if (rest.length > 0) throw new UsageError('list takes no arguments')
      return { command }
    case 'run': {
      const [name, ...extra] = rest
      if (name === undefined) throw new UsageError('expected a job name')
      if (extra.length > 0) throw new UsageError('expected one job name')
      return { command, name, data: parseData(data) }
    }
    case 'status': {
      const [runId, ...extra] = rest
      if (runId === undefined || extra.length > 0) {
        throw new UsageError('expected one run id')
      }
      if (!UUID.test(runId)) throw new UsageError(`not a run id: ${runId}`)
      return { command, runId }
    }
    case undefined:
      throw new UsageError('expected a command')
    default:
      throw new UsageError(`unknown command: ${command}`)
  }
}

function yesNo(value: boolean): string {
  return value ? 'yes' : 'no'
}

export function formatJob(job: JobInfo): string {
  return [
    `${job.name}: ${job.description}`,
    `  schedule: ${job.cron ?? 'none'}`,
    `  source: ${job.source ?? '-'}  dataset: ${job.dataset ?? '-'}`,
    `  chat: ${yesNo(job.chat)}  on demand: ${yesNo(job.onDemand)}`,
    `  params: ${JSON.stringify(job.params)}`,
  ].join('\n')
}

function time(date: Date | null): string {
  return date === null ? '-' : date.toISOString()
}

function runLine(run: RunView): string {
  return `${run.dataset ?? '-'} ${run.status} attempt ${String(run.attempt)} fetched ${String(run.fetched)} upserted ${String(run.upserted)} deleted ${String(run.deleted)} skipped ${String(run.skipped)}`
}

export function formatStatus({
  run,
  events,
  children,
  waitingForWorker,
}: RunStatusView): string {
  const lines = [
    `run ${run.id}`,
    `job: ${run.job}`,
    `status: ${run.status}`,
    `trigger: ${run.trigger}  started by: ${run.startedBy ?? '-'}`,
    `attempt: ${String(run.attempt)}`,
    `started: ${time(run.startedAt)}  finished: ${time(run.finishedAt)}`,
    `counts: fetched ${String(run.fetched)}, upserted ${String(run.upserted)}, deleted ${String(run.deleted)}, skipped ${String(run.skipped)}`,
  ]
  if (run.error !== null) lines.push(`error: ${JSON.stringify(run.error)}`)
  if (waitingForWorker) lines.push(QUEUED_HINT)
  lines.push(`events: ${String(events.length)}`)
  for (const event of events) {
    lines.push(
      `  ${event.time.toISOString()} ${event.level} ${event.step}: ${event.message}`,
    )
  }
  if (children.length > 0) {
    lines.push('children:')
    for (const child of children) lines.push(`  ${runLine(child)}`)
  }
  return lines.join('\n')
}

function databaseHost(url: string): string {
  return URL.parse(url)?.host ?? 'unknown'
}

export type JobCommandOptions = {
  argv: readonly string[]
  env: Record<string, string | undefined>
  /** Where `.env` is read from; given as `undefined`, no file is read. */
  root?: string | undefined
  stdout?: (message: string) => void
  stderr?: (message: string) => void
  jobs?: JobList
  bossSchema?: string
  now?: () => Date
}

function describeError(
  error: unknown,
  env: Record<string, string | undefined>,
): string {
  if (error instanceof ConfigError) return error.message
  const text = error instanceof Error ? error.message : String(error)
  return scrubEnvSecrets(env, text)
}

export async function runJobCommand(
  options: JobCommandOptions,
): Promise<number> {
  const {
    argv,
    env,
    stdout = console.log,
    stderr = console.error,
    jobs = shippedJobs,
    bossSchema = JOB_SCHEMA,
    now,
  } = options
  const root = 'root' in options ? options.root : findRepoRoot()
  let args: JobArgs
  try {
    args = parseJobArgs(argv)
  } catch (error) {
    if (!(error instanceof UsageError)) throw error
    stderr(`${error.message}\n${usage}`)
    return 1
  }
  if (args.command === 'list') {
    stdout(jobs.info().map(formatJob).join('\n\n'))
    return 0
  }
  try {
    if (root !== undefined) loadEnvFile(env, root)
    const config = loadDatabaseConfig(env)
    if (config.DATABASE_URL === undefined) {
      throw new ConfigError('DATABASE_URL is required to run or read a job')
    }
    const secrets = Object.fromEntries(secretKeys.map(key => [key, env[key]]))
    const handle = createDb(config.DATABASE_URL, {
      connectTimeoutMs: CONNECT_TIMEOUT_MS,
    })
    const control = createJobControl({
      pool: handle.pool,
      db: handle.db,
      jobs,
      redactor: createRedactor(secrets),
      logger: createLogger({ ...loggerSettings(config), secrets }, 2),
      trigger: 'cli',
      scope: 'all',
      bossSchema,
      ...(now === undefined ? {} : { now }),
    })
    try {
      if (args.command === 'status') {
        const found = await control.status(args.runId)
        if (found === undefined) {
          stderr(`no run ${args.runId}`)
          return 1
        }
        stdout(formatStatus(found))
        return 0
      }
      const result = await control.start(args.name, args.data, startedBy(env))
      if ('refused' in result) {
        const issues = (result.issues ?? []).map(
          issue =>
            `  ${issue.path.map(String).join('.') || '(params)'}: ${issue.message}`,
        )
        stderr([result.message, ...issues].join('\n'))
        return 1
      }
      stdout(
        [
          `run ${result.runId} ${result.started ? 'started' : 'already queued or running'}`,
          `job ${result.jobId}`,
          `database ${databaseHost(config.DATABASE_URL)}`,
        ].join('\n'),
      )
      return 0
    } finally {
      await control.close()
      await handle.close()
    }
  } catch (error) {
    stderr(describeError(error, env))
    return 1
  }
}
