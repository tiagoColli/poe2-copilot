import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { describe, expect, test } from 'vitest'
import { MAX_BODY_BYTES, readJsonInput, sendJson } from './http-json.ts'

function body(text: string, contentType?: string): IncomingMessage {
  return Object.assign(Readable.from([Buffer.from(text)]), {
    headers: contentType === undefined ? {} : { 'content-type': contentType },
  }) as unknown as IncomingMessage
}

describe('readJsonInput', () => {
  test('no body gives an empty object', async () => {
    expect(await readJsonInput(body(''))).toEqual({ input: {} })
  })

  test('valid JSON with a JSON content type gives the value', async () => {
    expect(
      await readJsonInput(body('{"a":1}', 'application/json; charset=utf-8')),
    ).toEqual({ input: { a: 1 } })
  })

  test('another content type gives 415', async () => {
    expect(await readJsonInput(body('{}', 'text/plain'))).toEqual({
      status: 415,
      error: 'unsupported_media_type',
    })
  })

  test('a body with no content type gives 415', async () => {
    expect(await readJsonInput(body('{}'))).toEqual({
      status: 415,
      error: 'unsupported_media_type',
    })
  })

  test('invalid JSON gives 400', async () => {
    expect(await readJsonInput(body('{', 'application/json'))).toEqual({
      status: 400,
      error: 'invalid_json',
    })
  })

  test('a body over the limit gives 413', async () => {
    const big = 'x'.repeat(MAX_BODY_BYTES + 1)
    expect(await readJsonInput(body(big, 'application/json'))).toEqual({
      status: 413,
      error: 'payload_too_large',
    })
  })
})

describe('an oversize body is refused without being read in full', () => {
  test('a declared content-length over the limit is 413 and reads no chunk', async () => {
    let pulled = 0
    const source = Readable.from(
      (function* () {
        pulled += 1
        yield Buffer.from('{}')
      })(),
    )
    const req = Object.assign(source, {
      headers: {
        'content-type': 'application/json',
        'content-length': String(MAX_BODY_BYTES + 1),
      },
    }) as unknown as IncomingMessage
    expect(await readJsonInput(req)).toEqual({
      status: 413,
      error: 'payload_too_large',
    })
    expect(pulled).toBe(0)
  })

  test('a body with no length stops being read once it passes the limit', async () => {
    let chunks = 0
    const source = Readable.from(
      (function* () {
        for (let i = 0; i < 100; i += 1) {
          chunks += 1
          yield Buffer.alloc(MAX_BODY_BYTES / 4)
        }
      })(),
    )
    const req = Object.assign(source, {
      headers: { 'content-type': 'application/json' },
    }) as unknown as IncomingMessage
    expect(await readJsonInput(req)).toEqual({
      status: 413,
      error: 'payload_too_large',
    })
    expect(chunks).toBeLessThan(10)
  })
})

describe('sendJson', () => {
  test('writes the status, the JSON type, extra headers and the body', () => {
    const written: { status?: number; headers?: object; body?: string } = {}
    const res = {
      writeHead(status: number, headers: object) {
        written.status = status
        written.headers = headers
        return this
      },
      end(text: string) {
        written.body = text
      },
    } as unknown as ServerResponse
    sendJson(res, 201, { ok: true }, { 'X-A': 'b' })
    expect(written).toEqual({
      status: 201,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-A': 'b',
      },
      body: '{"ok":true}',
    })
  })
})
