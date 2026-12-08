import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { withLogContext, type Logger } from '@poe2/core'
import {
  sourceToolError,
  ToolError,
  type Issue,
  type Registry,
} from '@poe2/tools'
import type { Runtime } from './runtime.ts'

export type Transport = 'mcp-stdio' | 'mcp-http' | 'http'

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json }

export type Result =
  | { kind: 'ok'; value: Json }
  | { kind: 'invalid_input'; issues: Issue[] }
  | { kind: 'unknown_tool' }
  | { kind: 'tool_error'; message: string }
  | { kind: 'failed' }

export type Outcome = { requestId: string } & Result

export type ToolRuntime = Pick<Runtime, 'sources' | 'db' | 'jobs'>

export type RunToolOptions = {
  logger: Logger
  transport: Transport
  runtime: ToolRuntime
}

const MAX_LOGGED_NAME = 128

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
  { sources, db, jobs }: ToolRuntime,
): Promise<Result> {
  try {
    const result = await registry.call(name, rawInput, {
      logger,
      requestId,
      sources,
      db,
      jobs,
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
  { logger, transport, runtime }: RunToolOptions,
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
    )
    const durationMs = Math.round((performance.now() - startedAt) * 1000) / 1000
    log.info({ durationMs, ok: result.kind === 'ok' }, 'tool call')
    return { requestId, ...result }
  })
}
