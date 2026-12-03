import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import {
  ConfigError,
  createLogger,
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
import { createHttpServer } from './http.ts'
import { toMcpServer } from './mcp.ts'

const HOST = '127.0.0.1'

export type StartOptions = {
  env: Record<string, string | undefined>
  mode: 'http' | 'stdio'
  root?: string | undefined
  destination?: Parameters<typeof createLogger>[1]
  stderr?: (message: string) => void
  registry?: Registry
}

export type StartResult =
  { code: 1 } | { code: 0; port?: number; close: () => Promise<void> }

type Loaded = {
  envFile: string | null
  config: Readonly<Config>
  stderr: (message: string) => void
  registry: Registry
  destination: StartOptions['destination']
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, HOST, () => {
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

function logger(loaded: Loaded, fallback?: 2): Logger {
  return createLogger(
    loggerSettings(loaded.config),
    loaded.destination ?? fallback,
  )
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

async function startStdio(loaded: Loaded): Promise<StartResult> {
  const log = logger(loaded, 2)
  const server = toMcpServer(loaded.registry, {
    logger: log,
    transport: 'mcp-stdio',
  })
  await server.connect(new StdioServerTransport())
  const close = () => server.close()
  await logStarted(close, () => {
    log.info({ envFile: loaded.envFile }, 'started')
  })
  return { code: 0, close }
}

async function startHttp(loaded: Loaded): Promise<StartResult> {
  const log = logger(loaded)
  const server = createHttpServer({ registry: loaded.registry, logger: log })
  try {
    await listen(server, loaded.config.HTTP_PORT)
  } catch (error) {
    if (!isAddressInUse(error)) throw error
    loaded.stderr(
      `HTTP_PORT ${String(loaded.config.HTTP_PORT)} is already in use`,
    )
    return { code: 1 }
  }
  const { address, port } = server.address() as AddressInfo
  const url = `http://${address}:${String(port)}`
  const close = () => closeServer(server)
  await logStarted(close, () => {
    log.info({ envFile: loaded.envFile, url }, 'started')
  })
  return { code: 0, port, close }
}

export async function start({
  env,
  mode,
  root = findRepoRoot(),
  destination,
  stderr = console.error,
  registry = defaultRegistry,
}: StartOptions): Promise<StartResult> {
  try {
    const envFile = loadEnvFile(env, root) ?? null
    const loaded = {
      envFile,
      config: loadConfig(env),
      stderr,
      registry,
      destination,
    }
    return await (mode === 'stdio' ? startStdio(loaded) : startHttp(loaded))
  } catch (error) {
    stderr(
      error instanceof ConfigError
        ? error.message
        : scrubEnvSecrets(env, stackOf(error)),
    )
    return { code: 1 }
  }
}

export async function main(mode: StartOptions['mode']): Promise<void> {
  const result = await start({ env: process.env, mode })
  if (result.code !== 0) {
    process.exitCode = result.code
    return
  }
  const stop = () => {
    result.close().catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
