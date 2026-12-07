import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import {
  ConfigError,
  createLogger,
  createRedactor,
  findRepoRoot,
  loadConfig,
  loadEnvFile,
  loggerSettings,
  scrubEnvSecrets,
  type Config,
  type Logger,
} from '@poe2/core'
import { registry as defaultRegistry, type Registry } from '@poe2/tools'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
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

export type StartOptions = {
  env: Record<string, string | undefined>
  mode: 'http' | 'stdio'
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
}: Loaded): Promise<StartResult> {
  const server = toMcpServer(registry, {
    logger,
    transport: 'mcp-stdio',
    runtime,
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
  const server = createHttpServer({ registry, logger, runtime }, auth)
  const host = auth.mode === 'hosted' ? HOSTED_HOST : LOCAL_HOST
  try {
    await listen(server, host, config.HTTP_PORT)
  } catch (error) {
    if (!isAddressInUse(error)) throw error
    stderr(`HTTP_PORT ${String(config.HTTP_PORT)} is already in use`)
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
    const settings = loggerSettings(config)
    const logger = createLogger(
      settings,
      destination ?? (mode === 'stdio' ? 2 : undefined),
    )
    const runtime = createRuntime({
      config,
      logger,
      redactor: createRedactor(settings.secrets),
    })
    const loaded = { envFile, config, stderr, registry, logger, runtime }
    return await closeOnFailure(runtime, () =>
      mode === 'stdio' ? startStdio(loaded) : startHttp(loaded),
    )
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
