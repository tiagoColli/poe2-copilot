import { request, type OutgoingHttpHeaders } from 'node:http'
import { capture, type Capture } from '@poe2/core/testing'
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { MAX_BODY_BYTES } from './http.ts'
import { start } from './start.ts'
import {
  SOURCE_FAILURES,
  SOURCE_TOKENS,
  testRegistry,
  type SourceFailure,
} from './test-tools.ts'
import type { Registry } from '@poe2/tools'

type Reply = {
  status: number
  headers: Record<string, string | string[] | undefined>
  text: string
  json: () => unknown
}

let logs: Capture
let port: number
let close: (() => Promise<void>) | undefined

beforeAll(async () => {
  logs = capture()
  const result = await start({
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      HTTP_PORT: '0',
      HTTP_CONTACT: 'dev@example.com',
    },
    mode: 'http',
    destination: logs.stream,
    registry: testRegistry,
  })
  if (result.code !== 0 || result.port === undefined) {
    throw new Error('server did not start')
  }
  port = result.port
  close = result.close
})

afterAll(async () => {
  await close?.()
})

let mark = 0
beforeEach(() => {
  mark = logs.lines().length
})

function newLogLines() {
  return logs.lines().slice(mark)
}

function send(
  method: string,
  path: string,
  {
    headers = {},
    body,
  }: { headers?: OutgoingHttpHeaders; body?: string | undefined } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method, path, headers },
      res => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text,
            json: () => JSON.parse(text) as unknown,
          })
        })
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

function postJson(path: string, body: string, type = 'application/json') {
  return send('POST', path, { headers: { 'Content-Type': type }, body })
}

async function mcpClient() {
  const client = new Client({ name: 'test', version: '0.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}/mcp`),
    ),
  )
  return client
}

describe('GET /tools', () => {
  test('GET /tools lists ping with its input schema', async () => {
    const reply = await send('GET', '/tools')
    expect(reply.status).toBe(200)
    expect(reply.headers['content-type']).toBe(
      'application/json; charset=utf-8',
    )
    const tools = reply.json() as { name: string }[]
    expect(tools[0]).toEqual({
      name: 'ping',
      description: expect.any(String) as string,
      inputSchema: expect.objectContaining({
        type: 'object',
        properties: { message: { type: 'string', maxLength: 1000 } },
      }) as object,
    })
  })

  test('GET /tools and MCP tools/list return the same names and schemas from the one registry', async () => {
    const http = (await send('GET', '/tools')).json() as {
      name: string
      inputSchema: Record<string, unknown>
    }[]
    const client = await mcpClient()
    try {
      const { tools } = await client.listTools()
      expect(tools.map(t => t.name)).toEqual(
        testRegistry.offeredIn('mcp').map(t => t.name),
      )
      expect(tools.map(t => [t.name, t.inputSchema])).toEqual(
        http.map(t => [t.name, t.inputSchema]),
      )
    } finally {
      await client.close()
    }
  })
})

describe('GET /tools and the chat-only tools', () => {
  test('GET /tools does not list load_skill', async () => {
    const names = (
      (await send('GET', '/tools')).json() as { name: string }[]
    ).map(tool => tool.name)
    expect(testRegistry.get('load_skill')).toBeDefined()
    expect(names).not.toContain('load_skill')
  })
})

describe('POST /tools/:name', () => {
  test('POST /tools/ping returns 200 { result } with pong', async () => {
    const reply = await postJson('/tools/ping', '{"message":"hi"}')
    expect(reply.status).toBe(200)
    expect(reply.json()).toEqual({
      result: { pong: true, message: 'hi', at: expect.any(String) as string },
    })
  })

  test('an empty body counts as {}', async () => {
    const reply = await send('POST', '/tools/ping')
    expect(reply.status).toBe(200)
    expect(reply.json()).toMatchObject({ result: { pong: true } })
  })

  test('accepts a charset parameter on the content type', async () => {
    const reply = await postJson(
      '/tools/ping',
      '{}',
      'application/json; charset=utf-8',
    )
    expect(reply.status).toBe(200)
  })

  test('answers 400 invalid_input without echoing the value', async () => {
    const reply = await postJson('/tools/ping', '{"message":98765}')
    expect(reply.status).toBe(400)
    expect(reply.json()).toEqual({
      error: 'invalid_input',
      issues: [{ path: ['message'], message: expect.any(String) as string }],
    })
    expect(reply.text).not.toContain('98765')
  })

  test('answers 404 for an unknown tool', async () => {
    const reply = await postJson('/tools/nope', '{}')
    expect(reply.status).toBe(404)
    expect(reply.json()).toEqual({ error: 'unknown_tool' })
  })

  test('answers 400 invalid_json for a body that is not JSON', async () => {
    const reply = await postJson('/tools/ping', '{bad')
    expect(reply.status).toBe(400)
    expect(reply.json()).toEqual({ error: 'invalid_json' })
  })

  test('answers 415 for a body that is not application/json', async () => {
    const reply = await postJson('/tools/ping', '{}', 'text/plain')
    expect(reply.status).toBe(415)
  })

  test('answers 415 for a body without a content type', async () => {
    const reply = await send('POST', '/tools/ping', { body: '{}' })
    expect(reply.status).toBe(415)
  })

  test('answers 413 for a body over 1 MiB', async () => {
    const body = `"${'x'.repeat(MAX_BODY_BYTES - 1)}"`
    const reply = await postJson('/tools/ping', body)
    expect(reply.status).toBe(413)
  })

  test('answers 413 for a chunked body over 1 MiB', async () => {
    const body = `"${'x'.repeat(MAX_BODY_BYTES - 1)}"`
    const reply = await send('POST', '/tools/ping', {
      headers: {
        'Content-Type': 'application/json',
        'Transfer-Encoding': 'chunked',
      },
      body,
    })
    expect(reply.status).toBe(413)
  })

  test('answers 422 with the message of a ToolError', async () => {
    const reply = await postJson('/tools/fails', '{}')
    expect(reply.status).toBe(422)
    expect(reply.json()).toEqual({
      error: 'tool_error',
      message: 'unknown item',
    })
  })

  test('answers 500 with a requestId and no detail for an unexpected error', async () => {
    const reply = await postJson('/tools/crashes', '{}')
    expect(reply.status).toBe(500)
    expect(reply.json()).toEqual({
      error: 'tool_failed',
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
    })
    expect(reply.text).not.toContain('secret-detail-7')
  })

  test('a call over /tools logs transport http', async () => {
    await postJson('/tools/ping', '{"message":"SENTINEL-h1"}')
    const calls = newLogLines().filter(line => line.msg === 'tool call')
    expect(calls).toEqual([
      expect.objectContaining({ tool: 'ping', transport: 'http', ok: true }),
    ])
    expect(logs.text()).not.toContain('SENTINEL-h1')
  })

  test('answers 404 for a malformed percent-encoding', async () => {
    const reply = await send('POST', '/tools/%E0%A4%A')
    expect(reply.status).toBe(404)
    expect((await send('GET', '/tools')).status).toBe(200)
  })
})

describe('routing', () => {
  test.each([
    ['GET', '/tools/ping', 'POST'],
    ['DELETE', '/tools', 'GET'],
    ['POST', '/tools', 'GET'],
    ['GET', '/mcp', 'POST'],
    ['DELETE', '/mcp', 'POST'],
  ])('%s %s answers 405 with Allow %s', async (method, path, allow) => {
    const reply = await send(method, path)
    expect(reply.status).toBe(405)
    expect(reply.headers.allow).toBe(allow)
  })

  test('answers 404 not_found for an unknown path', async () => {
    const reply = await send('GET', '/nope')
    expect(reply.status).toBe(404)
    expect(reply.json()).toEqual({ error: 'not_found' })
  })

  test.each([['/tools'], ['/mcp']])(
    'refuses a foreign Host header on %s',
    async path => {
      const reply = await send('POST', path, {
        headers: { Host: 'evil.com', 'Content-Type': 'application/json' },
        body: '{}',
      })
      expect(reply.status).toBe(403)
    },
  )

  test.each([
    ['GET', '/tools'],
    ['POST', '/mcp'],
  ])('refuses a foreign Origin header on %s %s', async (method, path) => {
    const reply = await send(method, path, {
      headers: {
        Origin: 'http://evil.com',
        'Content-Type': 'application/json',
      },
      body: method === 'POST' ? '{}' : undefined,
    })
    expect(reply.status).toBe(403)
  })

  test('accepts a localhost Origin header', async () => {
    const reply = await send('GET', '/tools', {
      headers: { Origin: `http://localhost:${String(port)}` },
    })
    expect(reply.status).toBe(200)
  })

  test('answers 413 for an MCP body over 1 MiB', async () => {
    const reply = await send('POST', '/mcp', {
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: `"${'x'.repeat(MAX_BODY_BYTES - 1)}"`,
    })
    expect(reply.status).toBe(413)
  })
})

describe('MCP over Streamable HTTP', () => {
  test('an SDK client over Streamable HTTP calls ping at /mcp', async () => {
    const client = await mcpClient()
    try {
      const result = await client.callTool({
        name: 'ping',
        arguments: { message: 'hi' },
      })
      expect(result.isError).toBeFalsy()
      expect(result.structuredContent).toMatchObject({
        pong: true,
        message: 'hi',
      })
      expect(result.content).toEqual([
        { type: 'text', text: JSON.stringify(result.structuredContent) },
      ])
    } finally {
      await client.close()
    }
  })

  test('a call over /mcp logs transport mcp-http', async () => {
    const client = await mcpClient()
    try {
      await client.callTool({ name: 'ping', arguments: {} })
    } finally {
      await client.close()
    }
    const calls = newLogLines().filter(line => line.msg === 'tool call')
    expect(calls).toEqual([
      expect.objectContaining({
        tool: 'ping',
        transport: 'mcp-http',
        ok: true,
      }),
    ])
  })

  test('answers invalid input with our own message', async () => {
    const client = await mcpClient()
    try {
      const result = await client.callTool({
        name: 'ping',
        arguments: { message: 98765 },
      })
      expect(result.isError).toBe(true)
      expect(result.content).toEqual([
        {
          type: 'text',
          text: expect.stringMatching(/^Invalid input: message: /) as string,
        },
      ])
      expect(JSON.stringify(result)).not.toContain('98765')
    } finally {
      await client.close()
    }
  })

  test('hides the detail of an unexpected error', async () => {
    const client = await mcpClient()
    try {
      const result = await client.callTool({ name: 'crashes', arguments: {} })
      expect(result.isError).toBe(true)
      expect(result.content).toEqual([
        {
          type: 'text',
          text: expect.stringMatching(
            /^Tool failed \(requestId [0-9a-f-]{36}\)$/,
          ) as string,
        },
      ])
      expect(JSON.stringify(result)).not.toContain('secret-detail-7')
    } finally {
      await client.close()
    }
  })

  test('answers a ToolError with its message', async () => {
    const client = await mcpClient()
    try {
      const result = await client.callTool({ name: 'fails', arguments: {} })
      expect(result.isError).toBe(true)
      expect(result.content).toEqual([{ type: 'text', text: 'unknown item' }])
    } finally {
      await client.close()
    }
  })

  test('returns an array result as text without structuredContent', async () => {
    const client = await mcpClient()
    try {
      const result = await client.callTool({
        name: 'returns',
        arguments: { kind: 'array' },
      })
      expect(result.isError).toBeFalsy()
      expect(result.content).toEqual([{ type: 'text', text: '[1,2]' }])
      expect(result).not.toHaveProperty('structuredContent')
    } finally {
      await client.close()
    }
  })

  test('answers a result JSON cannot hold as a failure', async () => {
    const client = await mcpClient()
    try {
      const result = await client.callTool({
        name: 'returns',
        arguments: { kind: 'bigint' },
      })
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toMatch(/Tool failed \(requestId /)
    } finally {
      await client.close()
    }
  })

  test('serves 20 calls in a row without leaking', async () => {
    for (let i = 0; i < 20; i++) {
      const client = await mcpClient()
      const result = await client.callTool({ name: 'ping', arguments: {} })
      expect(result.isError).toBeFalsy()
      await client.close()
    }
    expect((await send('GET', '/tools')).status).toBe(200)
  })
})

describe('source failures', () => {
  test.each(Object.keys(SOURCE_FAILURES) as SourceFailure[])(
    'a %s failure is 422 over HTTP and isError over MCP',
    async kind => {
      const { message } = SOURCE_FAILURES[kind]
      const reply = await postJson(
        '/tools/throws-source',
        JSON.stringify({ kind }),
      )
      expect(reply.status).toBe(422)
      expect(reply.json()).toEqual({ error: 'tool_error', message })

      const client = await mcpClient()
      try {
        const result = await client.callTool({
          name: 'throws-source',
          arguments: { kind },
        })
        expect(result.isError).toBe(true)
        expect(result.content).toEqual([{ type: 'text', text: message }])
        const seen = `${reply.text} ${JSON.stringify(result)} ${JSON.stringify(newLogLines())}`
        for (const token of SOURCE_TOKENS) expect(seen).not.toContain(token)
      } finally {
        await client.close()
      }
    },
  )
})

describe('router failure', () => {
  test('answers 500 internal and keeps serving when a route throws', async () => {
    const broken: Registry = {
      ...testRegistry,
      offeredIn: () => {
        throw new Error('list-broke-4')
      },
    }
    const out = capture()
    const result = await start({
      env: {
        NODE_ENV: 'test',
        HTTP_PORT: '0',
        HTTP_CONTACT: 'dev@example.com',
      },
      mode: 'http',
      destination: out.stream,
      registry: broken,
    })
    if (result.code !== 0) throw new Error('server did not start')
    try {
      const url = `http://127.0.0.1:${String(result.port)}`
      const reply = await fetch(`${url}/tools`)
      expect(reply.status).toBe(500)
      expect(await reply.json()).toEqual({ error: 'internal' })
      expect(out.lines()).toContainEqual(
        expect.objectContaining({
          level: 50,
          err: expect.objectContaining({ message: 'list-broke-4' }) as object,
        }),
      )
      expect((await fetch(`${url}/nope`)).status).toBe(404)
    } finally {
      await result.close()
    }
  })
})
