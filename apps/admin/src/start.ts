import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  createSchedulePreview,
  createAdminService,
  handleAdmin,
  shippedForms,
} from '@poe2/admin'
import {
  adminConfigSchema,
  ConfigError,
  createFileBlobBackend,
  createLogger,
  createRedactor,
  findRepoRoot,
  loadEnvFile,
  loggerSettings,
  parseConfig,
  resolveRawStoreRoot,
  scrubEnvSecrets,
  scrubSecrets,
  type Logger,
} from '@poe2/core'
import { createDb, createRawStore, JOB_SCHEMA, type DbHandle } from '@poe2/db'
import {
  createJobControl,
  jobs as shippedJobs,
  type JobControl,
  type JobControlOptions,
  type JobList,
} from '@poe2/jobs'
import { startedBy } from '@poe2/jobs/command'
import { rawRegistry } from '@poe2/sources'
import {
  localhostHostValidation,
  localhostOriginValidation,
} from '@modelcontextprotocol/node'
import { closeAll, closeWithin } from './closing.ts'

/** The admin API is local only: it never binds another address. */
export const ADMIN_HOST = '127.0.0.1'
const CONNECT_TIMEOUT_MS = 5000
const STATEMENT_TIMEOUT_MS = 15_000
const DB_CLOSE_TIMEOUT_MS = 5000

type AdminDb = Pick<DbHandle, 'db' | 'pool' | 'close'>

export type StartAdminOptions = {
  env: Record<string, string | undefined>
  root?: string | undefined
  destination?: Parameters<typeof createLogger>[1]
  stderr?: (message: string) => void
  jobs?: JobList
  bossSchema?: string
  openDb?: (url: string, logger: Logger) => AdminDb
  createControl?: (options: JobControlOptions) => JobControl
  dbCloseTimeoutMs?: number
}

export type StartAdminResult =
  | { code: 1 }
  | { code: 0; port: number; host: string; close: () => Promise<void> }

/** `host:port/name` of a postgres URL, with no user or password. */
export function databaseName(url: string): string {
  const parsed = URL.parse(url)
  if (parsed === null) return 'unknown'
  return `${parsed.host}${decodeURIComponent(parsed.pathname)}`
}

/** The admin's pool: bounded queries, and pool errors logged without the URL's secrets. */
export function openAdminDb(url: string, logger: Logger): DbHandle {
  const scrub = scrubSecrets([url])
  return createDb(url, {
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    statementTimeoutMs: STATEMENT_TIMEOUT_MS,
    onError: error => {
      const message = error.message || error.name
      logger.error(
        { errorName: error.name, error: scrub ? scrub(message) : message },
        'database pool error',
      )
    },
  })
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, ADMIN_HOST, () => {
      server.off('error', reject)
      resolve()
    })
  })
}

function closeServer(server: Server): Promise<void> {
  return new Promise(resolve => {
    server.close(() => {
      resolve()
    })
    server.closeAllConnections()
  })
}

function isAddressInUse(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
  )
}

function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const code = (error as { code?: unknown }).code
  return error.message || `${error.name} (${String(code)})`
}

function stackOf(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error)
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res
    .writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    .end(text)
}

export function createAdminServer(
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>,
  logger: Logger,
): Server {
  const validHost = localhostHostValidation()
  const validOrigin = localhostOriginValidation()
  const admitted = (req: IncomingMessage, res: ServerResponse) =>
    validHost(req, res) && validOrigin(req, res)
  const serve = (req: IncomingMessage, res: ServerResponse) => {
    handle(req, res)
      .then(handled => {
        if (!handled) sendJson(res, 404, { error: 'not_found' })
      })
      .catch((err: unknown) => {
        logger.error({ err }, 'admin request failed')
        if (res.headersSent) res.destroy()
        else sendJson(res, 500, { error: 'internal' })
      })
  }
  const server = createServer((req, res) => {
    if (admitted(req, res)) serve(req, res)
  })
  server.on('checkContinue', (req: IncomingMessage, res: ServerResponse) => {
    if (!admitted(req, res)) return
    res.writeContinue()
    serve(req, res)
  })
  return server
}

/**
 * The admin API on 127.0.0.1:`ADMIN_PORT`, over `DATABASE_URL`. It fails to
 * start when the database cannot be reached or its job tables are missing.
 */
export async function startAdmin({
  env,
  root = findRepoRoot(),
  destination,
  stderr = console.error,
  jobs = shippedJobs,
  bossSchema = JOB_SCHEMA,
  openDb = openAdminDb,
  createControl = createJobControl,
  dbCloseTimeoutMs = DB_CLOSE_TIMEOUT_MS,
}: StartAdminOptions): Promise<StartAdminResult> {
  let handle: AdminDb | undefined
  let control: JobControl | undefined
  let logger: Logger | undefined
  const cleanup = () =>
    closeAll([
      () => control?.close() ?? Promise.resolve(),
      () =>
        handle === undefined
          ? Promise.resolve()
          : closeWithin(handle.close, dbCloseTimeoutMs, logger),
    ])
  try {
    loadEnvFile(env, root ?? null)
    const config = parseConfig(adminConfigSchema, env)
    if (config.DATABASE_URL === undefined) {
      throw new ConfigError('DATABASE_URL is required for the admin API')
    }
    const database = databaseName(config.DATABASE_URL)
    const settings = loggerSettings(config)
    logger = createLogger(settings, destination)
    const rawRoot = resolveRawStoreRoot(config.RAW_STORE_PATH, {
      repoRoot: root,
    })
    handle = openDb(config.DATABASE_URL, logger)
    let ready: boolean
    try {
      const { rows } = await handle.pool.query<{ ready: boolean }>(
        "select to_regclass(format('%I.schedule', $1::text)) is not null as ready",
        [bossSchema],
      )
      ready = rows[0]?.ready === true
    } catch (error) {
      stderr(
        scrubEnvSecrets(
          env,
          `cannot reach the database at ${database}: ${messageOf(error)}`,
        ),
      )
      await cleanup().catch(() => undefined)
      return { code: 1 }
    }
    if (!ready) {
      throw new ConfigError('Job tables are missing: run pnpm db:migrate')
    }
    const { db, pool } = handle
    control = createControl({
      pool,
      db,
      jobs,
      redactor: createRedactor(settings.secrets),
      logger,
      trigger: 'admin',
      scope: 'all',
      bossSchema,
    })
    const service = createAdminService({
      db,
      control,
      jobs,
      forms: shippedForms(jobs),
      rawStore: createRawStore({
        db,
        backend: createFileBlobBackend(rawRoot),
        registry: rawRegistry,
      }),
      rawRoot,
      database,
      bossSchema,
      by: startedBy(env),
      nextRun: createSchedulePreview(),
    })
    const server = createAdminServer(handleAdmin(service, logger), logger)
    try {
      await listen(server, config.ADMIN_PORT)
    } catch (error) {
      if (!isAddressInUse(error)) throw error
      stderr(`ADMIN_PORT ${String(config.ADMIN_PORT)} is already in use`)
      await cleanup().catch(() => undefined)
      return { code: 1 }
    }
    const { port, address: host } = server.address() as AddressInfo
    let closing: Promise<void> | undefined
    const close = () =>
      (closing ??= closeAll([() => closeServer(server), cleanup]))
    logger.info(
      { url: `http://${host}:${String(port)}`, database, rawRoot },
      'admin started',
    )
    return { code: 0, port, host, close }
  } catch (error) {
    await cleanup().catch(() => undefined)
    stderr(
      error instanceof ConfigError
        ? error.message
        : scrubEnvSecrets(env, stackOf(error)),
    )
    return { code: 1 }
  }
}

export async function main(): Promise<void> {
  const result = await startAdmin({ env: process.env })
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
