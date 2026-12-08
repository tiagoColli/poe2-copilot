import { open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  createLogger,
  findRepoRoot,
  loadDatabaseConfig,
  loadEnvFile,
  loggerSettings,
  parseGuideLinkList,
  type GuideLinkList,
  type GuideLinkProblem,
} from '@poe2/core'
import { createDb, type Db } from './client.ts'
import { UsageError } from './game-version-command.ts'
import { importGuideLinks, type GuideLinkImportResult } from './guide-links.ts'
import { databaseOf } from './league-command.ts'
import { describeError } from './migrate.ts'

export const MAX_GUIDE_LINK_FILE_BYTES = 1024 * 1024
const MAX_PROBLEM_LINES = 50

export const usage =
  'usage: pnpm guide-links:import <file> [--reviewed] [--check]\n' +
  '  <file> is a JSON guide-link list: { "links": [{ "url", "title", "guideType", ... }] }\n' +
  '  --reviewed  the list was reviewed: store its links as reviewed\n' +
  '  --check     run the import and roll it back: print the counts, write nothing'

export type GuideLinkArgs = { file: string; reviewed: boolean; check: boolean }

function parse(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      reviewed: { type: 'boolean', default: false },
      check: { type: 'boolean', default: false },
    },
  })
}

export function parseGuideLinkArgs(argv: readonly string[]): GuideLinkArgs {
  let parsed: ReturnType<typeof parse>
  try {
    parsed = parse(argv)
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error))
  }
  const [file, ...rest] = parsed.positionals
  if (file === undefined || rest.length > 0) {
    throw new UsageError('expected one file')
  }
  return { file, reviewed: parsed.values.reviewed, check: parsed.values.check }
}

class GuideLinkFileError extends Error {
  override name = 'GuideLinkFileError'
}

async function readListFile(path: string, shown: string): Promise<Buffer> {
  const handle = await open(path, 'r').catch(() => undefined)
  if (handle === undefined) throw new GuideLinkFileError(`cannot read ${shown}`)
  try {
    if (!(await handle.stat()).isFile()) {
      throw new GuideLinkFileError(`cannot read ${shown}: not a file`)
    }
    const buffer = Buffer.alloc(MAX_GUIDE_LINK_FILE_BYTES + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        length,
        buffer.length - length,
      )
      if (bytesRead === 0) break
      length += bytesRead
    }
    if (length > MAX_GUIDE_LINK_FILE_BYTES) {
      throw new GuideLinkFileError(
        `${shown} is larger than ${String(MAX_GUIDE_LINK_FILE_BYTES)} bytes`,
      )
    }
    return buffer.subarray(0, length)
  } finally {
    await handle.close()
  }
}

export function problemPath(path: GuideLinkProblem['path']): string {
  if (path.length === 0) return 'list'
  return path
    .map((part, index) =>
      typeof part === 'number'
        ? `[${String(part)}]`
        : `${index === 0 ? '' : '.'}${String(part)}`,
    )
    .join('')
}

function problemLines(problems: readonly GuideLinkProblem[]): string[] {
  const lines = problems
    .slice(0, MAX_PROBLEM_LINES)
    .map(problem => `${problemPath(problem.path)}: ${problem.message}`)
  if (problems.length > MAX_PROBLEM_LINES) {
    lines.push(`…and ${String(problems.length - MAX_PROBLEM_LINES)} more`)
  }
  return lines
}

async function readList(path: string, shown: string): Promise<GuideLinkList> {
  const bytes = await readListFile(path, shown)
  let value: unknown
  try {
    value = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new GuideLinkFileError(`${shown}: not valid JSON`)
  }
  const parsed = parseGuideLinkList(value)
  if (!parsed.ok) {
    throw new GuideLinkFileError(
      [`${shown}: the list is refused`, ...problemLines(parsed.problems)].join(
        '\n',
      ),
    )
  }
  return parsed.list
}

class CheckRollback extends Error {
  readonly result: GuideLinkImportResult

  constructor(result: GuideLinkImportResult) {
    super('check: rolled back')
    this.result = result
  }
}

async function checkImport(
  db: Db,
  list: GuideLinkList,
  status: 'reviewed' | 'unreviewed',
): Promise<GuideLinkImportResult> {
  try {
    await db.transaction(async tx => {
      throw new CheckRollback(await importGuideLinks(tx, list, { status }))
    })
  } catch (error) {
    if (error instanceof CheckRollback) return error.result
    throw error
  }
  throw new Error('check: the transaction was not rolled back')
}

export type ImportGuideLinksCommandOptions = {
  argv: readonly string[]
  env: Record<string, string | undefined>
  root?: string | undefined
  /** Where a relative `<file>` starts; `INIT_CWD` (set by pnpm) wins. */
  cwd?: string
  destination?: Parameters<typeof createLogger>[1]
  stderr?: (message: string) => void
}

export async function runImportGuideLinks({
  argv,
  env,
  root = findRepoRoot(),
  cwd = process.cwd(),
  destination,
  stderr = console.error,
}: ImportGuideLinksCommandOptions): Promise<number> {
  let args: GuideLinkArgs
  try {
    args = parseGuideLinkArgs(argv)
  } catch (error) {
    if (!(error instanceof UsageError)) throw error
    stderr(`${error.message}\n${usage}`)
    return 1
  }
  let list: GuideLinkList
  try {
    list = await readList(resolve(env.INIT_CWD ?? cwd, args.file), args.file)
  } catch (error) {
    if (!(error instanceof GuideLinkFileError)) throw error
    stderr(error.message)
    return 1
  }
  const status = args.reviewed ? 'reviewed' : 'unreviewed'
  try {
    loadEnvFile(env, root)
    const config = loadDatabaseConfig(env)
    const log = createLogger(loggerSettings(config), destination)
    const handle = createDb(config.DATABASE_URL)
    try {
      const result = args.check
        ? await checkImport(handle.db, list, status)
        : await importGuideLinks(handle.db, list, { status })
      log.info(
        {
          inserted: result.inserted,
          updated: result.updated,
          unchanged: result.unchanged,
          promoted: result.promoted,
          status,
          database: databaseOf(config.DATABASE_URL),
        },
        args.check ? 'guide links checked' : 'guide links imported',
      )
    } finally {
      await handle.close()
    }
    return 0
  } catch (error) {
    stderr(describeError(error, env))
    return 1
  }
}
