import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import {
  createHttpClient,
  createLogger,
  findRepoRoot,
  loadConfig,
  loadEnvFile,
  loggerSettings,
  scrubEnvSecrets,
  type Clock,
  type HttpClient,
  type Logger,
} from '@poe2/core'
import {
  createSnapshotRecorder,
  type SnapshotRecorder,
} from '@poe2/core/http-snapshots'
import { ZodError } from 'zod'
import { sourceSettings, type SourceAdapter } from './define.ts'
import { formatIssuePath, SourceError } from './errors.ts'
import { fetchSource } from './fetch.ts'
import {
  fixturePath,
  fixturesDir,
  recordFileProblem,
  type RecordEntry,
} from './fixtures.ts'

export type RecordOptions = {
  env: Record<string, string | undefined>
  entries: readonly RecordEntry[]
  dir?: string
  root?: string | undefined
  clock?: Clock
  destination?: Parameters<typeof createLogger>[1]
  stderr?: (message: string) => void
}

type Session = { recorder: SnapshotRecorder; http: HttpClient<string> }

function repeatedFiles(entries: readonly RecordEntry[]): string[] {
  const keys = entries.map(entry => entry.file.toLowerCase())
  return [
    ...new Set(
      entries
        .filter((entry, at) => keys.indexOf(entry.file.toLowerCase()) !== at)
        .map(entry => entry.file),
    ),
  ]
}

function messageOf(error: Error): string {
  const code = (error as { code?: unknown }).code
  return error.message || `${error.name} (${String(code)})`
}

function checkEntries(entries: readonly RecordEntry[]): void {
  if (entries.length === 0) throw new Error('the record list is empty')
  for (const { file } of entries) {
    const problem = recordFileProblem(file)
    if (problem !== undefined) throw new Error(problem)
  }
  const repeated = repeatedFiles(entries)
  if (repeated.length > 0) {
    throw new Error(`two record entries write ${repeated.join(', ')}`)
  }
}

export function errorText(error: unknown): string {
  if (error instanceof ZodError) {
    const issues = error.issues.map(
      issue => `${formatIssuePath(issue.path)}: ${issue.message}`,
    )
    return `invalid params (${issues.join('; ')})`
  }
  if (!(error instanceof Error)) return String(error)
  const text = messageOf(error)
  return error.cause instanceof Error
    ? `${text}: ${messageOf(error.cause)}`
    : text
}

type StoredSnapshot = { snapshot?: { responses?: { body?: unknown }[] } }

async function scrubFile(
  path: string,
  scrub: (body: Buffer) => Buffer,
): Promise<void> {
  const stored = JSON.parse(await readFile(path, 'utf8')) as StoredSnapshot[]
  for (const { snapshot } of stored) {
    for (const response of snapshot?.responses ?? []) {
      if (typeof response.body !== 'string') continue
      const bytes = Buffer.from(response.body, 'base64')
      response.body = scrub(bytes).toString('base64')
    }
  }
  await writeFile(path, JSON.stringify(stored, null, 2))
}

async function saveScrubbed(
  recorder: SnapshotRecorder,
  path: string,
  scrub: (body: Buffer) => Buffer,
): ReturnType<SnapshotRecorder['save']> {
  const unscrubbed = `${path}.unscrubbed`
  try {
    const result = await recorder.save(unscrubbed)
    if (result.saved) {
      await scrubFile(unscrubbed, scrub)
      await rename(unscrubbed, path)
    }
    return result
  } finally {
    await rm(unscrubbed, { force: true })
  }
}

async function recordOne(
  { recorder, http }: Session,
  { adapter, endpoint, params, file, scrub }: RecordEntry,
  dir: string,
): Promise<string | undefined> {
  let failure: unknown
  try {
    await fetchSource(http, adapter, endpoint, params)
  } catch (error) {
    failure = error
  }
  const path = fixturePath(file, dir)
  const result =
    scrub === undefined
      ? await recorder.save(path)
      : await saveScrubbed(recorder, path, scrub)
  if (!result.saved) {
    return failure === undefined || failure instanceof SourceError
      ? `not saved: ${result.reason}`
      : `not saved: ${result.reason}: ${errorText(failure)}`
  }
  return failure === undefined ? undefined : `saved, but ${errorText(failure)}`
}

async function recordAll(
  entries: readonly RecordEntry[],
  dir: string,
  open: (adapter: SourceAdapter) => Session,
  logger: Logger,
  report: (message: string) => void,
): Promise<number> {
  const sessions = new Map<SourceAdapter, Session>()
  let problems = 0
  try {
    for (const entry of entries) {
      const session = sessions.get(entry.adapter) ?? open(entry.adapter)
      sessions.set(entry.adapter, session)
      const label = `${entry.adapter.name} ${entry.endpoint} (${entry.file})`
      const problem = await recordOne(session, entry, dir).catch(
        (error: unknown) => `not saved: ${errorText(error)}`,
      )
      if (problem === undefined) {
        logger.info(
          {
            source: entry.adapter.name,
            endpoint: entry.endpoint,
            file: entry.file,
          },
          'fixture saved',
        )
      } else {
        problems += 1
        report(`${label}: ${problem}`)
      }
    }
  } finally {
    await Promise.allSettled(
      [...sessions.values()].flatMap(({ recorder, http }) => [
        http.close(),
        recorder.close(),
      ]),
    )
  }
  return problems
}

/**
 * Records every entry with real requests and returns the exit code: 0 only
 * when every entry was saved and still matches its schema.
 */
export async function runRecord({
  env,
  entries,
  dir = fixturesDir,
  root = findRepoRoot(),
  clock,
  destination,
  stderr = console.error,
}: RecordOptions): Promise<number> {
  const report = (message: string) => {
    stderr(scrubEnvSecrets(env, message))
  }
  try {
    checkEntries(entries)
    loadEnvFile(env, root)
    const config = loadConfig(env)
    const logger = createLogger(loggerSettings(config), destination)
    sourceSettings([...new Set(entries.map(entry => entry.adapter))])

    const open = (adapter: SourceAdapter): Session => {
      const recorder = createSnapshotRecorder({
        forbidden: [config.HTTP_CONTACT],
      })
      const http = createHttpClient<string>({
        config,
        logger,
        sources: sourceSettings([adapter]),
        dispatcher: recorder.dispatcher,
        ...(clock === undefined ? {} : { clock }),
      })
      return { recorder, http }
    }
    return (await recordAll(entries, dir, open, logger, report)) === 0 ? 0 : 1
  } catch (error) {
    report(errorText(error))
    return 1
  }
}
