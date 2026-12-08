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

/** The admin API is local only: it never binds another address. */
export const ADMIN_HOST = '127.0.0.1'
const CONNECT_TIMEOUT_MS = 5000

export type StartAdminOptions = {
  env: Record<string, string | undefined>
  root?: string | undefined
  destination?: Parameters<typeof createLogger>[1]
  stderr?: (message: string) => void
  jobs?: JobList
  bossSchema?: string
  openDb?: (url: string) => Pick<DbHandle, 'db' | 'pool' | 'close'>
  createControl?: (options: JobControlOptions) => JobControl
}

export type StartAdminResult =
  { code: 1 } | { code: 0; port: number; close: () => Promise<void> }

/** `host:port/name` of a postgres URL, with no user or password. */
export function databaseName(url: string): string {
  const parsed = URL.parse(url)
  if (parsed === null) return 'unknown'
  return `${parsed.host}${decodeURIComponent(parsed.pathname)}`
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

function createAdminServer(
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>,
): Server {
  const validHost = localhostHostValidation()
  const validOrigin = localhostOriginValidation()
  const admitted = (req: IncomingMessage, res: ServerResponse) =>
    validHost(req, res) && validOrigin(req, res)
  const serve = (req: IncomingMessage, res: ServerResponse) => {
    void handle(req, res).then(handled => {
      if (!handled) {
        res
          .writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
          .end(JSON.stringify({ error: 'not_found' }))
      }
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
  openDb = url => createDb(url, { connectTimeoutMs: CONNECT_TIMEOUT_MS }),
  createControl = createJobControl,
}: StartAdminOptions): Promise<StartAdminResult> {
  let handle: Pick<DbHandle, 'db' | 'pool' | 'close'> | undefined
  let control: JobControl | undefined
  const cleanup = async () => {
    await control?.close()
    await handle?.close()
  }
  try {
    loadEnvFile(env, root ?? null)
    const config = parseConfig(adminConfigSchema, env)
    if (config.DATABASE_URL === undefined) {
      throw new ConfigError('DATABASE_URL is required for the admin API')
    }
    const database = databaseName(config.DATABASE_URL)
    const settings = loggerSettings(config)
    const logger = createLogger(settings, destination)
    const rawRoot = resolveRawStoreRoot(config.RAW_STORE_PATH, {
      repoRoot: root,
    })
    handle = openDb(config.DATABASE_URL)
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
      await cleanup()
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
    const server = createAdminServer(handleAdmin(service, logger))
    try {
      await listen(server, config.ADMIN_PORT)
    } catch (error) {
      if (!isAddressInUse(error)) throw error
      stderr(`ADMIN_PORT ${String(config.ADMIN_PORT)} is already in use`)
      await cleanup()
      return { code: 1 }
    }
    const { port } = server.address() as AddressInfo
    const opened = { control, handle }
    let closing: Promise<void> | undefined
    const close = () =>
      (closing ??= (async () => {
        await closeServer(server)
        await opened.control.close()
        await opened.handle.close()
      })())
    logger.info(
      { url: `http://${ADMIN_HOST}:${String(port)}`, database, rawRoot },
      'admin started',
    )
    return { code: 0, port, close }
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
