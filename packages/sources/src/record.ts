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
  type SaveOptions,
  type SnapshotRecorder,
} from '@poe2/core/http-snapshots'
import { sourceSettings, type SourceAdapter } from './define.ts'
import { errorText, SourceError } from './errors.ts'
import { fetchRaw, fetchSource, parseSourceBody } from './fetch.ts'
import {
  entryParams,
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

function entryShapeCheck(entry: RecordEntry): void {
  const label = `${entry.adapter.name} ${entry.endpoint} (${entry.file})`
  const sources = [entry.params, entry.after, entry.paramsAt].filter(
    source => source !== undefined,
  )
  if (sources.length > 1) {
    throw new Error(`${label} has more than one of params, after and paramsAt`)
  }
  if (entry.status !== undefined && entry.trim !== undefined) {
    throw new Error(
      `${label} declares status ${String(entry.status)} and a trim`,
    )
  }
}

/**
 * Picks the entries to record from the CLI arguments: all of them, or with
 * `--source <name>` those of one adapter. A lone `--` (how pnpm forwards
 * arguments) is ignored.
 */
export function selectEntries(
  entries: readonly RecordEntry[],
  args: readonly string[],
): readonly RecordEntry[] {
  const rest = args[0] === '--' ? args.slice(1) : args
  if (rest.length === 0) return entries
  const [flag, name, ...extra] = rest
  if (flag !== '--source') throw new Error(`unknown argument ${flag ?? ''}`)
  if (name === undefined || name.startsWith('--') || extra.length > 0) {
    throw new Error('--source needs one source name')
  }
  const chosen = entries.filter(entry => entry.adapter.name === name)
  if (chosen.length === 0) throw new Error(`unknown source ${name}`)
  return chosen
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
  for (const entry of entries) entryShapeCheck(entry)
  entries.forEach((entry, at) => {
    if (entry.after === undefined) return
    const needed = entry.after.endpoint
    const feeding = entries
      .slice(0, at)
      .filter(
        earlier =>
          earlier.adapter === entry.adapter && earlier.endpoint === needed,
      ).length
    const label = `${entry.adapter.name} ${entry.endpoint} (${entry.file})`
    if (feeding === 0) {
      throw new Error(
        `${label} needs ${needed}, which no earlier entry of the same adapter records`,
      )
    }
    if (feeding > 1) {
      throw new Error(
        `${label} needs ${needed}, which two earlier entries of the same adapter record`,
      )
    }
  })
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
  options: SaveOptions,
): ReturnType<SnapshotRecorder['save']> {
  const unscrubbed = `${path}.unscrubbed`
  try {
    const result = await recorder.save(unscrubbed, options)
    if (result.saved) {
      await scrubFile(unscrubbed, scrub)
      await rename(unscrubbed, path)
    }
    return result
  } finally {
    await rm(unscrubbed, { force: true })
  }
}

function checkedTrim(
  { adapter, endpoint }: RecordEntry,
  trim: (body: Buffer) => Buffer,
): (body: Buffer) => Buffer {
  return body => {
    const trimmed = trim(body)
    try {
      parseSourceBody(adapter, endpoint, {
        body: trimmed,
        fetchedAt: new Date(0),
        cache: 'bypass',
        url: 'the trimmed body',
      })
    } catch (error) {
      throw new Error(
        `trimmed fixture no longer matches its schema: ${errorText(error)}`,
        { cause: error },
      )
    }
    return trimmed
  }
}

type Recorded = { problem: string | undefined; data?: unknown }

function save(
  recorder: SnapshotRecorder,
  path: string,
  scrub: ((body: Buffer) => Buffer) | undefined,
  options: SaveOptions,
): ReturnType<SnapshotRecorder['save']> {
  return scrub === undefined
    ? recorder.save(path, options)
    : saveScrubbed(recorder, path, scrub, options)
}

async function recordStatus(
  { recorder, http }: Session,
  entry: RecordEntry & { status: 404 },
  params: unknown,
  dir: string,
): Promise<Recorded> {
  const { adapter, endpoint, file, scrub, status } = entry
  let got: number | undefined
  let failure: unknown
  try {
    ;({ statusCode: got } = await fetchRaw(http, adapter, endpoint, params))
  } catch (error) {
    failure = error
  }
  const result = await save(recorder, fixturePath(file, dir), scrub, {
    status,
  })
  if (result.saved) return { problem: undefined }
  if (got !== undefined && got !== status) {
    return {
      problem: `not saved: expected HTTP ${String(status)}, got ${String(got)}`,
    }
  }
  return {
    problem:
      failure === undefined
        ? `not saved: ${result.reason}`
        : `not saved: ${result.reason}: ${errorText(failure)}`,
  }
}

async function recordOne(
  session: Session,
  entry: RecordEntry,
  params: unknown,
  dir: string,
): Promise<Recorded> {
  const { status } = entry
  if (status !== undefined) {
    return recordStatus(session, { ...entry, status }, params, dir)
  }
  const { recorder, http } = session
  const { adapter, endpoint, file, scrub, trim } = entry
  let failure: unknown
  let data: unknown
  try {
    ;({ data } = await fetchSource(http, adapter, endpoint, params))
  } catch (error) {
    failure = error
  }
  const options: SaveOptions =
    trim === undefined ? {} : { transformBody: checkedTrim(entry, trim) }
  const result = await save(recorder, fixturePath(file, dir), scrub, options)
  if (!result.saved) {
    return {
      problem:
        failure === undefined || failure instanceof SourceError
          ? `not saved: ${result.reason}`
          : `not saved: ${result.reason}: ${errorText(failure)}`,
    }
  }
  return failure === undefined
    ? { problem: undefined, data }
    : { problem: `saved, but ${errorText(failure)}` }
}

async function recordResolved(
  session: Session,
  entry: RecordEntry,
  recorded: ReadonlyMap<string, unknown>,
  dir: string,
  now: Date,
): Promise<Recorded> {
  const resolved = entryParams(entry, recorded, now)
  if (!resolved.ok) return { problem: `not saved: ${resolved.reason}` }
  return recordOne(session, entry, resolved.params, dir)
}

type RecordRun = {
  dir: string
  open: (adapter: SourceAdapter) => Session
  logger: Logger
  report: (message: string) => void
  now: () => number
}

async function recordAll(
  entries: readonly RecordEntry[],
  { dir, open, logger, report, now }: RecordRun,
): Promise<number> {
  const sessions = new Map<SourceAdapter, Session>()
  const recorded = new Map<SourceAdapter, Map<string, unknown>>()
  let problems = 0
  try {
    for (const entry of entries) {
      const session = sessions.get(entry.adapter) ?? open(entry.adapter)
      sessions.set(entry.adapter, session)
      const data = recorded.get(entry.adapter) ?? new Map<string, unknown>()
      recorded.set(entry.adapter, data)
      const label = `${entry.adapter.name} ${entry.endpoint} (${entry.file})`
      const result = await recordResolved(
        session,
        entry,
        data,
        dir,
        new Date(now()),
      ).catch((error: unknown): Recorded => ({
        problem: `not saved: ${errorText(error)}`,
      }))
      const { problem } = result
      if (problem === undefined) {
        if (entry.status === undefined) data.set(entry.endpoint, result.data)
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
    const now = clock === undefined ? Date.now : () => clock.now()
    const problems = await recordAll(entries, {
      dir,
      open,
      logger,
      report,
      now,
    })
    return problems === 0 ? 0 : 1
  } catch (error) {
    report(errorText(error))
    return 1
  }
}
