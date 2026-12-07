import { request } from 'node:http'
import { capture, type Capture } from '@poe2/core/testing'
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { start, type StartResult } from './start.ts'
import { testRegistry } from './test-tools.ts'

const TOKEN = 'h'.repeat(32)
const FLY_HOST = 'poe2-copilot-server.fly.dev'

type Reply = {
  status: number
  headers: Record<string, string | string[] | undefined>
  text: string
}

type Running = { port: number; logs: Capture; close: () => Promise<void> }

async function startServer(env: Record<string, string>): Promise<Running> {
  const logs = capture()
  const result: StartResult = await start({
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      HTTP_PORT: '0',
      HTTP_CONTACT: 'dev@example.com',
      ...env,
    },
    mode: 'http',
    destination: logs.stream,
    registry: testRegistry,
  })
  if (result.code !== 0 || result.port === undefined) {
    throw new Error('server did not start')
  }
  return { port: result.port, logs, close: result.close }
}

function send(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method, path, headers },
      res => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

/** Sends `Expect: 100-continue` and the body only if the server says continue. */
function sendExpectingContinue(
  port: number,
  headers: Record<string, string>,
): Promise<{ status: number; continued: boolean }> {
  const body = '{}'
  return new Promise((resolve, reject) => {
    let continued = false
    const req = request({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/tools/ping',
      headers: {
        ...headers,
        expect: '100-continue',
        'content-type': 'application/json',
        'content-length': String(body.length),
      },
    })
    req.on('continue', () => {
      continued = true
      req.end(body)
    })
    req.on('response', res => {
      res.resume()
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, continued })
        req.destroy()
      })
    })
    req.on('error', reject)
    req.flushHeaders()
  })
}

function startedLine(logs: Capture) {
  return logs.lines().find(line => line.msg === 'started')
}

const auth = { authorization: `Bearer ${TOKEN}` }
const json = { 'content-type': 'application/json' }

describe('hosted HTTP server', () => {
  let server: Running

  beforeAll(async () => {
    server = await startServer({ HOSTED: 'true', SERVER_TOKEN: TOKEN })
  })

  afterAll(async () => {
    await server.close()
  })

  test.each([
    ['GET', '/tools'],
    ['POST', '/tools/ping'],
    ['POST', '/mcp'],
    ['GET', '/mcp'],
    ['DELETE', '/mcp'],
    ['HEAD', '/tools'],
    ['OPTIONS', '/tools'],
    ['GET', '/nope'],
    ['GET', `/tools?token=${TOKEN}`],
  ])(
    '%s %s without a token is 401 and closes the connection',
    async (method, path) => {
      const reply = await send(server.port, method, path, json, '{}')
      expect(reply.status).toBe(401)
      expect(reply.headers['www-authenticate']).toBe('Bearer')
      expect(reply.headers.connection).toBe('close')
      expect(reply.text).not.toContain(TOKEN)
    },
  )

  test('a wrong token is 401', async () => {
    const reply = await send(server.port, 'GET', '/tools', {
      authorization: `Bearer ${'z'.repeat(32)}`,
    })
    expect(reply.status).toBe(401)
  })

  test('a request that expects 100-continue gets 401 before it sends its body', async () => {
    expect(await sendExpectingContinue(server.port, {})).toEqual({
      status: 401,
      continued: false,
    })
  })

  test('with the token, a request that expects 100-continue is served', async () => {
    expect(await sendExpectingContinue(server.port, auth)).toEqual({
      status: 200,
      continued: true,
    })
  })

  test('the right token lists the tools', async () => {
    const reply = await send(server.port, 'GET', '/tools', auth)
    expect(reply.status).toBe(200)
    expect(JSON.parse(reply.text)).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'ping' })]),
    )
  })

  test('the scheme may be followed by several spaces', async () => {
    const reply = await send(server.port, 'GET', '/tools', {
      authorization: `Bearer   ${TOKEN}`,
    })
    expect(reply.status).toBe(200)
  })

  test('the right token calls a tool', async () => {
    const reply = await send(
      server.port,
      'POST',
      '/tools/ping',
      { ...auth, ...json },
      '{}',
    )
    expect(reply.status).toBe(200)
  })

  test('an MCP client with the token lists the tools over /mcp', async () => {
    const client = new Client({ name: 'test', version: '0.0.0' })
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${String(server.port)}/mcp`),
        { requestInit: { headers: auth } },
      ),
    )
    try {
      const { tools } = await client.listTools()
      expect(tools.map(tool => tool.name)).toContain('ping')
    } finally {
      await client.close()
    }
  })

  test('the Fly hostname and a foreign Origin are accepted with the token', async () => {
    const reply = await send(server.port, 'GET', '/tools', {
      ...auth,
      host: FLY_HOST,
      origin: 'https://claude.ai',
    })
    expect(reply.status).toBe(200)
  })

  test('it listens on every interface and logs that it is hosted', () => {
    expect(startedLine(server.logs)).toMatchObject({
      url: `http://0.0.0.0:${String(server.port)}`,
      hosted: true,
    })
  })

  test('the token never appears in the logs', async () => {
    await send(server.port, 'GET', '/tools', {
      authorization: `Bearer ${TOKEN}x`,
    })
    await send(server.port, 'GET', '/tools', auth)
    expect(server.logs.text()).not.toContain(TOKEN)
  })
})

describe('local HTTP server with a SERVER_TOKEN set', () => {
  let server: Running

  beforeAll(async () => {
    server = await startServer({ HOSTED: 'false', SERVER_TOKEN: TOKEN })
  })

  afterAll(async () => {
    await server.close()
  })

  test('needs no token', async () => {
    const reply = await send(server.port, 'GET', '/tools')
    expect(reply.status).toBe(200)
  })

  test('still refuses a host that is not localhost, even with the token', async () => {
    const reply = await send(server.port, 'GET', '/tools', {
      ...auth,
      host: FLY_HOST,
    })
    expect(reply.status).toBe(403)
  })

  test('listens on loopback only and logs that it is not hosted', () => {
    expect(startedLine(server.logs)).toMatchObject({
      url: `http://127.0.0.1:${String(server.port)}`,
      hosted: false,
    })
  })
})

describe('hosted startup', () => {
  test('HOSTED without SERVER_TOKEN refuses to start the HTTP server', async () => {
    const errors: string[] = []
    const result = await start({
      env: {
        NODE_ENV: 'test',
        HTTP_PORT: '0',
        HTTP_CONTACT: 'dev@example.com',
        HOSTED: 'true',
      },
      mode: 'http',
      destination: capture().stream,
      stderr: message => errors.push(message),
      registry: testRegistry,
    })
    expect(result.code).toBe(1)
    expect(errors.join('\n')).toContain('SERVER_TOKEN is required')
  })
})
