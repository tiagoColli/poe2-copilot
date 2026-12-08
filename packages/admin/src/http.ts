import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Logger } from '@poe2/core'
import { MAX_PASTE_BYTES, PasteInputError, PasteRefusedError } from '@poe2/jobs'
import { z } from 'zod'
import { patchNoteRequest } from './forms.ts'
import { refusalStatus, type AdminRefusal } from './refusals.ts'
import { parseRunsQuery } from './runs-query.ts'
import type { AdminService } from './service.ts'

export const ADMIN_PREFIX = '/api/admin'
export const MAX_ADMIN_BODY_BYTES = 1024 * 1024
export const MAX_PATCH_NOTE_REQUEST_BYTES = 4 * 1024 * 1024

const PASTE_REFUSED =
  'the feed already stored this note; send replace: true to keep your text'

type Reply = { status: number; body: unknown; headers?: Record<string, string> }
type Handler = (
  req: IncomingMessage,
  params: readonly string[],
  url: URL,
) => Promise<Reply> | Reply
type Route = { pattern: readonly string[]; methods: Record<string, Handler> }

const startBody = z.strictObject({
  params: z.record(z.string(), z.unknown()).optional(),
})

function sendJson(res: ServerResponse, reply: Reply): void {
  res
    .writeHead(reply.status, {
      'Content-Type': 'application/json; charset=utf-8',
      ...reply.headers,
    })
    .end(JSON.stringify(reply.body))
}

function isJsonType(header: string): boolean {
  return header.split(';')[0]?.trim().toLowerCase() === 'application/json'
}

async function readBody(
  req: IncomingMessage,
  limit: number,
): Promise<Buffer | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size <= limit) chunks.push(chunk)
  }
  return size > limit ? undefined : Buffer.concat(chunks)
}

async function readJson(
  req: IncomingMessage,
  limit: number,
): Promise<{ input: unknown } | Reply> {
  const type = req.headers['content-type']
  if (type !== undefined && !isJsonType(type)) {
    return { status: 415, body: { error: 'unsupported_media_type' } }
  }
  const body = await readBody(req, limit)
  if (body === undefined) {
    return { status: 413, body: { error: 'payload_too_large', limit } }
  }
  if (body.length === 0) return { input: {} }
  if (type === undefined) {
    return { status: 415, body: { error: 'unsupported_media_type' } }
  }
  try {
    return { input: JSON.parse(body.toString('utf8')) as unknown }
  } catch {
    return { status: 400, body: { error: 'invalid_json' } }
  }
}

function invalidInput(error: z.ZodError): Reply {
  return {
    status: 400,
    body: {
      error: 'invalid_input',
      issues: error.issues.map(issue => ({
        path: issue.path.map(String),
        message: issue.message,
      })),
    },
  }
}

function refused(refusal: AdminRefusal): Reply {
  return {
    status: refusalStatus(refusal.refused),
    body: {
      error: refusal.refused,
      message: refusal.message,
      ...(refusal.issues === undefined
        ? {}
        : {
            issues: refusal.issues.map(issue => ({
              path: issue.path.map(String),
              message: issue.message,
            })),
          }),
    },
  }
}

function routes(service: AdminService): Route[] {
  return [
    {
      pattern: ['health'],
      methods: {
        GET: async () => ({ status: 200, body: await service.health() }),
      },
    },
    {
      pattern: ['runs'],
      methods: {
        GET: async (_req, _params, url) => {
          const query = parseRunsQuery(url.searchParams, new Date())
          if ('issues' in query) {
            return {
              status: 400,
              body: { error: 'invalid_query', issues: query.issues },
            }
          }
          return { status: 200, body: await service.runs(query) }
        },
      },
    },
    {
      pattern: ['runs', ':id'],
      methods: {
        GET: async (_req, [id = '']) => {
          const found = await service.run(id)
          return found === undefined
            ? { status: 404, body: { error: 'not_found' } }
            : { status: 200, body: found }
        },
      },
    },
    {
      pattern: ['jobs'],
      methods: { GET: () => ({ status: 200, body: service.jobs() }) },
    },
    {
      pattern: ['jobs', ':name', 'start'],
      methods: {
        POST: async (req, [name = '']) => {
          const read = await readJson(req, MAX_ADMIN_BODY_BYTES)
          if (!('input' in read)) return read
          const parsed = startBody.safeParse(read.input)
          if (!parsed.success) return invalidInput(parsed.error)
          const result = await service.start(name, parsed.data.params)
          if ('refused' in result) return refused(result)
          return { status: 202, body: result }
        },
      },
    },
    {
      pattern: ['forms'],
      methods: { GET: () => ({ status: 200, body: service.forms() }) },
    },
    {
      pattern: ['forms', 'patch-note'],
      methods: {
        POST: async req => {
          const read = await readJson(req, MAX_PATCH_NOTE_REQUEST_BYTES)
          if (!('input' in read)) return read
          const parsed = patchNoteRequest.safeParse(read.input)
          if (!parsed.success) return invalidInput(parsed.error)
          if (Buffer.byteLength(parsed.data.body, 'utf8') > MAX_PASTE_BYTES) {
            return {
              status: 413,
              body: { error: 'payload_too_large', limit: MAX_PASTE_BYTES },
            }
          }
          try {
            const result = await service.addPatchNote(parsed.data)
            if ('refused' in result) return refused(result)
            return { status: 202, body: result }
          } catch (error) {
            if (error instanceof PasteInputError) {
              return {
                status: 400,
                body: { error: 'invalid_input', issues: error.issues },
              }
            }
            if (error instanceof PasteRefusedError) {
              return {
                status: 409,
                body: { error: 'paste_refused', message: PASTE_REFUSED },
              }
            }
            throw error
          }
        },
      },
    },
  ]
}

function segmentsOf(pathname: string): string[] | undefined {
  const rest = pathname.slice(ADMIN_PREFIX.length).replace(/^\/|\/$/g, '')
  if (rest === '') return []
  try {
    return rest.split('/').map(segment => decodeURIComponent(segment))
  } catch {
    return undefined
  }
}

function match(
  route: Route,
  segments: readonly string[],
): string[] | undefined {
  if (route.pattern.length !== segments.length) return undefined
  const params: string[] = []
  for (const [i, part] of route.pattern.entries()) {
    const segment = segments[i] ?? ''
    if (part.startsWith(':')) {
      if (segment === '') return undefined
      params.push(segment)
    } else if (part !== segment) {
      return undefined
    }
  }
  return params
}

/**
 * The admin API as a request handler. It answers every path under
 * `/api/admin` and resolves `false`, writing nothing, for any other path, so
 * a host server can mount it next to its own routes.
 */
export function handleAdmin(
  service: AdminService,
  logger: Logger,
): (req: IncomingMessage, res: ServerResponse) => Promise<boolean> {
  const table = routes(service)
  return async (req, res) => {
    const url = URL.parse(req.url ?? '/', 'http://localhost')
    if (
      url === null ||
      (url.pathname !== ADMIN_PREFIX &&
        !url.pathname.startsWith(`${ADMIN_PREFIX}/`))
    ) {
      return false
    }
    try {
      const segments = segmentsOf(url.pathname)
      const found =
        segments === undefined
          ? undefined
          : table
              .map(route => ({ route, params: match(route, segments) }))
              .find(entry => entry.params !== undefined)
      if (found?.params === undefined) {
        sendJson(res, { status: 404, body: { error: 'not_found' } })
        return true
      }
      const handler = found.route.methods[req.method ?? 'GET']
      if (handler === undefined) {
        sendJson(res, {
          status: 405,
          body: { error: 'method_not_allowed' },
          headers: { Allow: Object.keys(found.route.methods).join(', ') },
        })
        return true
      }
      sendJson(res, await handler(req, found.params, url))
    } catch (error) {
      logger.error({ err: error }, 'admin request failed')
      if (!res.headersSent) {
        sendJson(res, { status: 500, body: { error: 'internal' } })
      } else {
        res.end()
      }
    }
    return true
  }
}
