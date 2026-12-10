import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import {
  DEFAULT_MEMORY_MAX_ENTRIES,
  withLogContext,
  type Logger,
} from '@poe2/core'
import {
  sourceToolError,
  ToolError,
  type Issue,
  type Registry,
  type Surface,
  type ToolSettings,
  type ToolTurn,
  type ToolUser,
} from '@poe2/tools'
import type { Runtime } from './runtime.ts'

export type Transport = 'mcp-stdio' | 'mcp-http' | 'http' | 'chat'

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json }

export type Result =
  | { kind: 'ok'; value: Json }
  | { kind: 'invalid_input'; issues: Issue[] }
  | { kind: 'unknown_tool' }
  | { kind: 'tool_error'; message: string }
  | { kind: 'failed' }

export type Outcome = { requestId: string } & Result

export type ToolRuntime = Pick<Runtime, 'sources' | 'db' | 'jobs'> & {
  /** A runtime built without settings gets the defaults. */
  settings?: ToolSettings
}

export type RunToolOptions = {
  logger: Logger
  transport: Transport
  runtime: ToolRuntime
  /** Who is calling. The server sets it; the model never does. */
  user?: ToolUser
  /** Aborts when the caller stops waiting. */
  signal?: AbortSignal
  /** The chat conversation the call belongs to; only the chat loop sets it. */
  conversationId?: string
  /** The chat turn the call belongs to; only the chat loop sets it. */
  turn?: ToolTurn
}

const MAX_LOGGED_NAME = 128

type Caller = {
  transport: Transport
  user: ToolUser | undefined
  signal: AbortSignal | undefined
  conversationId: string | undefined
  turn: ToolTurn | undefined
}

const NEEDS_ADMIN = 'This tool needs the admin role'
const NEEDS_USER = 'The chat needs a signed-in user'

function surfaceOf(transport: Transport): Surface {
  return transport === 'chat' ? 'chat' : 'mcp'
}

const SOURCE_ERROR_FIELDS = [
  'code',
  'source',
  'endpoint',
  'status',
  'networkCode',
  'neededMs',
] as const

function sourceErrorFields(error: unknown): Record<string, unknown> {
  if (typeof error !== 'object' || error === null) return {}
  const fields: Record<string, unknown> = {}
  for (const name of SOURCE_ERROR_FIELDS) {
    if (name in error) fields[name] = (error as Record<string, unknown>)[name]
  }
  return fields
}

function toJson(value: unknown): Json {
  const text = JSON.stringify(value) as string | undefined
  return text === undefined ? null : (JSON.parse(text) as Json)
}

async function execute(
  registry: Registry,
  name: string,
  rawInput: unknown,
  logger: Logger,
  requestId: string,
  { sources, db, jobs, settings }: ToolRuntime,
  { transport, user, signal, conversationId, turn }: Caller,
): Promise<Result> {
  const tool = registry.get(name)
  if (tool === undefined || !tool.offeredIn.includes(surfaceOf(transport))) {
    return { kind: 'unknown_tool' }
  }
  if (transport === 'chat' && user === undefined) {
    return { kind: 'tool_error', message: NEEDS_USER }
  }
  if (tool.role === 'admin' && user?.role === 'member') {
    return { kind: 'tool_error', message: NEEDS_ADMIN }
  }
  try {
    const result = await registry.call(name, rawInput, {
      logger,
      requestId,
      sources,
      db,
      jobs,
      settings: settings ?? { memoryMaxEntries: DEFAULT_MEMORY_MAX_ENTRIES },
      ...(conversationId !== undefined && { conversationId }),
      ...(user && { user }),
      ...(signal && { signal }),
      ...(turn && { turn }),
    })
    if (result.kind !== 'ok') return result
    return { kind: 'ok', value: toJson(result.value) }
  } catch (error) {
    if (error instanceof ToolError) {
      return { kind: 'tool_error', message: error.message }
    }
    const mapped = sourceToolError(error)
    if (mapped !== undefined) {
      logger.warn(sourceErrorFields(error), 'tool source error')
      return { kind: 'tool_error', message: mapped.message }
    }
    logger.error({ err: error }, 'tool failed')
    return { kind: 'failed' }
  }
}

export function runTool(
  registry: Registry,
  name: string,
  rawInput: unknown,
  {
    logger,
    transport,
    runtime,
    user,
    signal,
    conversationId,
    turn,
  }: RunToolOptions,
): Promise<Outcome> {
  const requestId = randomUUID()
  return withLogContext({ requestId }, async () => {
    const tool = name.slice(0, MAX_LOGGED_NAME)
    const log = logger.child({ tool, transport })
    const startedAt = performance.now()
    const result = await execute(
      registry,
      name,
      rawInput,
      log,
      requestId,
      runtime,
      { transport, user, signal, conversationId, turn },
    )
    const durationMs = Math.round((performance.now() - startedAt) * 1000) / 1000
    log.info({ durationMs, ok: result.kind === 'ok' }, 'tool call')
    return { requestId, ...result }
  })
}
