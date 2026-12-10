import {
  createLogger,
  findRepoRoot,
  loadDatabaseConfig,
  loadEnvFile,
  loggerSettings,
  type Logger,
} from '@poe2/core'
import { createDb } from './client.ts'
import { CASE_ID_PATTERN } from './chat/reports.ts'
import { createSystemData, type SystemData } from './chat/system.ts'
import { describeError } from './migrate.ts'

export const usage =
  'usage: pnpm report:eval-case <report-id> <case-id>\n' +
  '       pnpm report:eval-case <report-id> --clear\n' +
  `  <case-id> matches ${String(CASE_ID_PATTERN)}, for example kb-q1 or report:abc\n` +
  '  reports live in the shared database: env -u DATABASE_URL ENV_FILE=.env.shared pnpm report:eval-case ...'

type Door = Pick<SystemData, 'markReportEvalCase'>

export type ReportEvalCaseArgs = { reportId: string; caseId: string | null }

class UsageError extends Error {
  override name = 'UsageError'
}

export function parseReportEvalCaseArgs(
  argv: readonly string[],
): ReportEvalCaseArgs {
  const clear = argv.includes('--clear')
  const rest = argv.filter(arg => arg !== '--clear')
  const [reportId, caseId, ...extra] = rest
  if (reportId === undefined || reportId.startsWith('-') || extra.length > 0) {
    throw new UsageError('expected a report id and a case id, or --clear')
  }
  if (clear) {
    if (caseId !== undefined) {
      throw new UsageError('give a case id or --clear, not both')
    }
    return { reportId, caseId: null }
  }
  if (caseId === undefined) throw new UsageError('expected a case id')
  if (!CASE_ID_PATTERN.test(caseId)) {
    throw new UsageError(
      `the case id does not match ${String(CASE_ID_PATTERN)}`,
    )
  }
  return { reportId, caseId }
}

export type ReportEvalCaseOptions = {
  argv: readonly string[]
  system: Door
  stdout?: (message: string) => void
  stderr?: (message: string) => void
}

/** The command without the database: 0 marked or cleared, 1 misused or an unknown report. */
export async function reportEvalCaseCommand({
  argv,
  system,
  stdout = console.log,
  stderr = console.error,
}: ReportEvalCaseOptions): Promise<number> {
  let args: ReportEvalCaseArgs
  try {
    args = parseReportEvalCaseArgs(argv)
  } catch (error) {
    if (!(error instanceof UsageError)) throw error
    stderr(`${error.message}\n${usage}`)
    return 1
  }
  const result = await system.markReportEvalCase(args.reportId, args.caseId)
  if (!result.found) {
    stderr(`no report ${args.reportId}`)
    return 1
  }
  stdout(
    args.caseId === null
      ? `cleared the eval case of report ${args.reportId}`
      : `report ${args.reportId} is now eval case ${args.caseId}`,
  )
  return 0
}

export type RunReportEvalCaseOptions = {
  argv: readonly string[]
  env: Record<string, string | undefined>
  root?: string | undefined
  destination?: Parameters<typeof createLogger>[1]
  stdout?: (message: string) => void
  stderr?: (message: string) => void
}

export async function runReportEvalCase({
  argv,
  env,
  root = findRepoRoot(),
  destination,
  stdout,
  stderr = console.error,
}: RunReportEvalCaseOptions): Promise<number> {
  try {
    parseReportEvalCaseArgs(argv)
  } catch (error) {
    if (!(error instanceof UsageError)) throw error
    stderr(`${error.message}\n${usage}`)
    return 1
  }
  try {
    loadEnvFile(env, root)
    const config = loadDatabaseConfig(env)
    const logger: Logger = createLogger(loggerSettings(config), destination)
    const handle = createDb(config.DATABASE_URL)
    try {
      return await reportEvalCaseCommand({
        argv,
        system: createSystemData(handle.db, { logger }),
        ...(stdout === undefined ? {} : { stdout }),
        stderr,
      })
    } finally {
      await handle.close()
    }
  } catch (error) {
    stderr(describeError(error, env))
    return 1
  }
}
