import type { IncomingMessage, ServerResponse } from 'node:http'

export const MAX_BODY_BYTES = 1024 * 1024

export type JsonInput = { input: unknown } | { status: number; error: string }

export function sendJson(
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
  const declared = Number(req.headers['content-length'] ?? 0)
  if (declared > MAX_BODY_BYTES) return undefined
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) return undefined
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/** The JSON body of a request, or the status and code to refuse it with. */
export async function readJsonInput(req: IncomingMessage): Promise<JsonInput> {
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
