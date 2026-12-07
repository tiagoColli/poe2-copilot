import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { Logger } from '@poe2/core'
import type { Registry } from '@poe2/tools'
import {
  localhostHostValidation,
  localhostOriginValidation,
  NodeStreamableHTTPServerTransport,
} from '@modelcontextprotocol/node'
import { isAuthorized } from './auth.ts'
import { toMcpServer } from './mcp.ts'
import { runTool, type Outcome, type ToolRuntime } from './run-tool.ts'

export const MAX_BODY_BYTES = 1024 * 1024

type Deps = { registry: Registry; logger: Logger; runtime: ToolRuntime }
type Handler = (
  deps: Deps,
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<void> | void
type Route = { method: string; handle: Handler }
type JsonInput = { input: unknown } | { status: number; error: string }

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res
    .writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      ...headers,
    })
    .end(JSON.stringify(body))
}

function isJsonType(header: string): boolean {
  return header.split(';')[0]?.trim().toLowerCase() === 'application/json'
}

async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size <= MAX_BODY_BYTES) chunks.push(chunk)
  }
  return size > MAX_BODY_BYTES ? undefined : Buffer.concat(chunks)
}

async function readJsonInput(req: IncomingMessage): Promise<JsonInput> {
  const type = req.headers['content-type']
  if (type !== undefined && !isJsonType(type)) {
    return { status: 415, error: 'unsupported_media_type' }
  }
  const body = await readBody(req)
  if (body === undefined) return { status: 413, error: 'payload_too_large' }
  if (body.length === 0) return { input: {} }
  if (type === undefined) {
    return { status: 415, error: 'unsupported_media_type' }
  }
  try {
    return { input: JSON.parse(body.toString('utf8')) }
  } catch {
    return { status: 400, error: 'invalid_json' }
  }
}

const STATUS: Record<Outcome['kind'], number> = {
  ok: 200,
  invalid_input: 400,
  unknown_tool: 404,
  tool_error: 422,
  failed: 500,
}

function outcomeBody(outcome: Outcome): unknown {
  switch (outcome.kind) {
    case 'ok':
      return { result: outcome.value }
    case 'invalid_input':
      return { error: 'invalid_input', issues: outcome.issues }
    case 'unknown_tool':
      return { error: 'unknown_tool' }
    case 'tool_error':
      return { error: 'tool_error', message: outcome.message }
    case 'failed':
      return { error: 'tool_failed', requestId: outcome.requestId }
  }
}

function callTool(name: string): Handler {
  return async ({ registry, logger, runtime }, req, res) => {
    const read = await readJsonInput(req)
    if (!('input' in read)) {
      sendJson(res, read.status, { error: read.error })
      return
    }
    const outcome = await runTool(registry, name, read.input, {
      logger,
      transport: 'http',
      runtime,
    })
    sendJson(res, STATUS[outcome.kind], outcomeBody(outcome))
  }
}

const listTools: Handler = ({ registry }, _req, res) => {
  const tools = registry.list().map(tool => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.jsonSchema,
  }))
  sendJson(res, 200, tools)
}

const handleMcp: Handler = async ({ registry, logger, runtime }, req, res) => {
  const server = toMcpServer(registry, {
    logger,
    transport: 'mcp-http',
    runtime,
  })
  const transport = new NodeStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    maxRequestBodySize: MAX_BODY_BYTES,
  })
  res.on('close', () => {
    Promise.all([transport.close(), server.close()]).catch((err: unknown) => {
      logger.error({ err }, 'mcp close failed')
    })
  })
  await server.connect(transport)
  await transport.handleRequest(req, res)
}

function toolName(pathname: string): string | undefined {
  const rest = pathname.slice('/tools/'.length)
  if (rest === '' || rest.includes('/')) return undefined
  try {
    return decodeURIComponent(rest)
  } catch {
    return undefined
  }
}

function match(pathname: string): Route | undefined {
  if (pathname === '/mcp') return { method: 'POST', handle: handleMcp }
  if (pathname === '/tools') return { method: 'GET', handle: listTools }
  if (!pathname.startsWith('/tools/')) return undefined
  const name = toolName(pathname)
  return name === undefined
    ? undefined
    : { method: 'POST', handle: callTool(name) }
}

async function route(
  deps: Deps,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1')
  const target = match(pathname)
  if (target === undefined) {
    sendJson(res, 404, { error: 'not_found' })
  } else if (req.method !== target.method) {
    sendJson(
      res,
      405,
      { error: 'method_not_allowed' },
      { Allow: target.method },
    )
  } else {
    await target.handle(deps, req, res)
  }
}

/**
 * `local`: loopback only, the localhost Host and Origin checks.
 * `hosted`: every request must send `Authorization: Bearer <token>`; this
 * replaces the localhost checks, since the server is reached by its public name.
 */
export type HttpAuth =
  { mode: 'local' } | { mode: 'hosted'; bearerToken: string }

function unauthorized(res: ServerResponse): void {
  sendJson(
    res,
    401,
    { error: 'unauthorized' },
    { 'WWW-Authenticate': 'Bearer', Connection: 'close' },
  )
}

export function createHttpServer(deps: Deps, auth: HttpAuth): Server {
  const validHost = localhostHostValidation()
  const validOrigin = localhostOriginValidation()
  const admitted = (req: IncomingMessage, res: ServerResponse): boolean => {
    if (auth.mode === 'local') {
      return validHost(req, res) && validOrigin(req, res)
    }
    if (isAuthorized(req.headers.authorization, auth.bearerToken)) return true
    unauthorized(res)
    return false
  }
  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    route(deps, req, res).catch((err: unknown) => {
      deps.logger.error({ err }, 'http request failed')
      if (res.headersSent) res.destroy()
      else sendJson(res, 500, { error: 'internal' })
    })
  }
  const server = createServer((req, res) => {
    if (admitted(req, res)) handle(req, res)
  })
  server.on('checkContinue', (req: IncomingMessage, res: ServerResponse) => {
    if (!admitted(req, res)) return
    res.writeContinue()
    handle(req, res)
  })
  return server
}
