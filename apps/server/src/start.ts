import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { join } from 'node:path'
import {
  ConfigError,
  createLogger,
  findRepoRoot,
  loadConfig,
  loadEnvFile,
  loggerSettings,
  requireConfigKeys,
  scrubEnvSecrets,
  type Config,
  type Logger,
} from '@poe2/core'
import type { SessionData } from '@poe2/db/chat'
import {
  defaultSkillCatalog,
  registry as defaultRegistry,
  type Registry,
  type ToolUser,
} from '@poe2/tools'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import type { ApiRoute } from './chat/api.ts'
import { createChatServer } from './chat/http.ts'
import { loadWebFiles, type WebFiles } from './chat/web-files.ts'
import { createHttpServer, type HttpAuth } from './http.ts'
import { toMcpServer } from './mcp.ts'
import {
  closeAll,
  closeOnFailure,
  createRuntime as defaultCreateRuntime,
  type Runtime,
} from './runtime.ts'

const LOCAL_HOST = '127.0.0.1'
/** A hosted server is reached through its provider's proxy. */
const HOSTED_HOST = '0.0.0.0'

function httpAuth(config: Readonly<Config>): HttpAuth | undefined {
  if (!config.HOSTED) return { mode: 'local' }
  const bearerToken = config.SERVER_TOKEN
  return bearerToken === undefined ? undefined : { mode: 'hosted', bearerToken }
}

/**
 * The user local callers act as, from `LOCAL_USER_ID`. Only stdio and a local
 * HTTP server read it: a hosted server and the chat get their user from login.
 */
export function localUser(
  config: Readonly<Config>,
  mode: StartOptions['mode'],
  logger: Pick<Logger, 'warn'>,
): ToolUser | undefined {
  const { LOCAL_USER_ID: id, LOCAL_USER_ROLE: role = 'admin' } = config
  if (id === undefined || mode === 'chat') return undefined
  if (mode === 'http' && config.HOSTED) {
    logger.warn('LOCAL_USER_ID is ignored on a hosted server')
    return undefined
  }
  return { id, role }
}

export type StartOptions = {
  env: Record<string, string | undefined>
  mode: 'http' | 'stdio' | 'chat'
  root?: string | undefined
  destination?: Parameters<typeof createLogger>[1]
  stderr?: (message: string) => void
  registry?: Registry
  /** Builds the HTTP client, the sources and the database handle. */
  createRuntime?: typeof defaultCreateRuntime
}

export type StartResult =
  { code: 1 } | { code: 0; port?: number; close: () => Promise<void> }

type Loaded = {
  envFile: string | null
  config: Readonly<Config>
  stderr: (message: string) => void
  registry: Registry
  logger: Logger
  runtime: Runtime
}

function listen(server: Server, host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
}

/** Listens on the port the named key holds; false when it is taken. */
async function listenReporting(
  server: Server,
  host: string,
  key: 'HTTP_PORT' | 'CHAT_PORT',
  config: Readonly<Config>,
  stderr: (message: string) => void,
): Promise<boolean> {
  try {
    await listen(server, host, config[key])
    return true
  } catch (error) {
    if (!isAddressInUse(error)) throw error
    stderr(`${key} ${String(config[key])} is already in use`)
    return false
  }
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

function stackOf(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error)
}

function once(close: () => Promise<void>): () => Promise<void> {
  let closing: Promise<void> | undefined
  return () => (closing ??= close())
}

async function logStarted(
  close: () => Promise<void>,
  write: () => void,
): Promise<void> {
  try {
    write()
  } catch (error) {
    await close()
    throw error
  }
}

async function startStdio({
  registry,
  logger,
  runtime,
  envFile,
  config,
}: Loaded): Promise<StartResult> {
  const user = localUser(config, 'stdio', logger)
  const server = toMcpServer(registry, {
    logger,
    transport: 'mcp-stdio',
    runtime,
    ...(user && { user }),
  })
  server.server.onclose = () => {
    runtime.close().catch((err: unknown) => {
      logger.error({ err }, 'runtime close failed')
    })
  }
  await server.connect(new StdioServerTransport())
  const stop = () => server.close()
  await logStarted(stop, () => {
    logger.info({ envFile, cache: runtime.cacheStore }, 'started')
  })
  return { code: 0, close: once(() => closeAll([stop, () => runtime.close()])) }
}

async function startHttp({
  registry,
  logger,
  runtime,
  envFile,
  config,
  stderr,
}: Loaded): Promise<StartResult> {
  const auth = httpAuth(config)
  if (auth === undefined) {
    stderr(
      'SERVER_TOKEN is required when HOSTED=true (the HTTP server is authenticated)',
    )
    return { code: 1 }
  }
  const user = localUser(config, 'http', logger)
  const server = createHttpServer(
    { registry, logger, runtime, ...(user && { user }) },
    auth,
  )
  const host = auth.mode === 'hosted' ? HOSTED_HOST : LOCAL_HOST
  if (!(await listenReporting(server, host, 'HTTP_PORT', config, stderr))) {
    return { code: 1 }
  }
  const { address, port } = server.address() as AddressInfo
  const url = `http://${address}:${String(port)}`
  const stop = () => closeServer(server)
  await logStarted(stop, () => {
    logger.info(
      { envFile, url, hosted: config.HOSTED, cache: runtime.cacheStore },
      'started',
    )
  })
  return {
    code: 0,
    port,
    close: once(() => closeAll([stop, () => runtime.close()])),
  }
}

const WEB_BUILD_HINT = 'the web app is not built: run `pnpm web:build`'

/** The built web app; hosted needs it, a local chat serves `/api` without it. */
function webFiles(
  root: string | undefined,
  { config, logger, stderr }: Pick<Loaded, 'config' | 'logger' | 'stderr'>,
): { web?: WebFiles } | undefined {
  const web =
    root === undefined ? undefined : loadWebFiles(join(root, 'apps/web/dist'))
  if (web !== undefined) return { web }
  if (config.HOSTED) {
    stderr(WEB_BUILD_HINT)
    return undefined
  }
  logger.warn(`${WEB_BUILD_HINT}; serving /api only`)
  return {}
}

const LOGIN_KEYS = [
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'AUTH_SECRET',
  'PUBLIC_BASE_URL',
  'FIRST_ADMIN_EMAIL',
] as const

/**
 * The chat's routes and gate. Better Auth and the chat code load here and
 * nowhere else, so the worker and the tools server (256 MB) never pay for them.
 */
async function chatApp({ config, logger, runtime, registry }: Loaded) {
  const keys = requireConfigKeys(config, [...LOGIN_KEYS, 'OPENROUTER_API_KEY'])
  const { db } = runtime
  if (db === undefined) throw new Error('the chat needs a database')
  const [{ createChatApp, buildApi }, { wireChat }, { createAuth }, models] =
    await Promise.all([
      import('./chat/app.ts'),
      import('./chat/wire.ts'),
      import('./login/auth.ts'),
      Promise.all([import('@poe2/model'), import('@poe2/db/system')]),
    ])
  const [{ createModelClient }, { createSystemData }] = models
  const catalog = await defaultSkillCatalog()
  const auth = createAuth({ config, db, logger })
  const api = buildApi({
    db,
    auth,
    publicOrigin: new URL(keys.PUBLIC_BASE_URL).origin,
    logger,
  })
  const chat = wireChat({
    db,
    config,
    logger,
    model: createModelClient({ config, logger, sources: runtime.sources }),
    registry,
    runtime,
    catalog,
    system: createSystemData(db, { logger }),
  })
  return createChatApp({
    logger,
    authorize: api.authorize,
    // the sign-in and admin routes never read the request's data layer
    routes: [
      ...(api.routes as unknown as ApiRoute<SessionData>[]),
      ...chat.routes,
    ],
    context: chat.context,
    onStart: chat.onStart,
    beforeClose: chat.beforeClose,
  })
}

async function startChat(
  loaded: Loaded,
  root: string | undefined,
): Promise<StartResult> {
  const { logger, runtime, envFile, config, stderr } = loaded
  if (config.DATABASE_URL === undefined) {
    stderr('DATABASE_URL is required to start the chat')
    return { code: 1 }
  }
  const files = webFiles(root, loaded)
  if (files === undefined) return { code: 1 }
  const app = await chatApp(loaded)
  const server = createChatServer({ logger, api: app.api, ...files })
  // before listening: a turn started by a request must not be marked interrupted
  await app.onStart()
  const host = config.HOSTED ? HOSTED_HOST : LOCAL_HOST
  if (!(await listenReporting(server, host, 'CHAT_PORT', config, stderr))) {
    return { code: 1 }
  }
  const { address, port } = server.address() as AddressInfo
  const url = `http://${address}:${String(port)}`
  const stop = () => closeServer(server)
  await logStarted(stop, () => {
    logger.info({ envFile, url, hosted: config.HOSTED }, 'started')
  })
  return {
    code: 0,
    port,
    close: once(() => closeAll([app.beforeClose, stop, () => runtime.close()])),
  }
}

export async function start({
  env,
  mode,
  root = findRepoRoot(),
  destination,
  stderr = console.error,
  registry = defaultRegistry,
  createRuntime = defaultCreateRuntime,
}: StartOptions): Promise<StartResult> {
  try {
    const envFile = loadEnvFile(env, root) ?? null
    const config = loadConfig(env)
    const logger = createLogger(
      loggerSettings(config),
      destination ?? (mode === 'stdio' ? 2 : undefined),
    )
    const runtime = createRuntime({ config, logger })
    const loaded = { envFile, config, stderr, registry, logger, runtime }
    return await closeOnFailure(runtime, () => {
      if (mode === 'stdio') return startStdio(loaded)
      return mode === 'chat' ? startChat(loaded, root) : startHttp(loaded)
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

export async function main(
  mode: StartOptions['mode'],
  overrides: Partial<Omit<StartOptions, 'env' | 'mode'>> = {},
): Promise<void> {
  const result = await start({ env: process.env, mode, ...overrides })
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
