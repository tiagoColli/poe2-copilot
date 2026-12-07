import { request } from 'node:http'
import { capture, type Capture } from '@poe2/core/testing'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { listenHost, start } from './start.ts'
import { testRegistry } from './test-tools.ts'

const TOKEN = 'h'.repeat(32)
const FLY_HOST = 'poe2-copilot-server.fly.dev'

type Reply = {
  status: number
  headers: Record<string, string | string[] | undefined>
  text: string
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
      HOSTED: 'true',
      SERVER_TOKEN: TOKEN,
    },
    mode: 'http',
    destination: logs.stream,
    registry: testRegistry,
  })
  if (result.code !== 0 || result.port === undefined) {
    throw new Error('hosted server did not start')
  }
  port = result.port
  close = result.close
})

afterAll(async () => {
  await close?.()
})

function send(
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

const auth = { authorization: `Bearer ${TOKEN}` }
const json = { 'content-type': 'application/json' }

describe('hosted HTTP server (E0-13 AC7)', () => {
  test.each([
    ['GET', '/tools'],
    ['POST', '/tools/ping'],
    ['POST', '/mcp'],
    ['GET', '/nope'],
  ])('%s %s without a token is 401', async (method, path) => {
    const reply = await send(method, path, json, '{}')
    expect(reply.status).toBe(401)
    expect(reply.headers['www-authenticate']).toBe('Bearer')
    expect(reply.text).not.toContain(TOKEN)
  })

  test('a wrong token is 401', async () => {
    const reply = await send('GET', '/tools', {
      authorization: `Bearer ${'z'.repeat(32)}`,
    })
    expect(reply.status).toBe(401)
  })

  test('the right token lists the tools', async () => {
    const reply = await send('GET', '/tools', auth)
    expect(reply.status).toBe(200)
    expect(JSON.parse(reply.text)).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'ping' })]),
    )
  })

  test('the right token calls a tool', async () => {
    const reply = await send('POST', '/tools/ping', { ...auth, ...json }, '{}')
    expect(reply.status).toBe(200)
  })

  test('the Fly hostname is accepted with the token (no localhost-only Host check)', async () => {
    const reply = await send('GET', '/tools', {
      ...auth,
      host: FLY_HOST,
    })
    expect(reply.status).toBe(200)
  })

  test('the token never appears in the logs', () => {
    expect(JSON.stringify(logs.lines())).not.toContain(TOKEN)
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

  test('a hosted server listens on every interface, a local one on loopback', () => {
    expect(listenHost({ HOSTED: true })).toBe('0.0.0.0')
    expect(listenHost({ HOSTED: false })).toBe('127.0.0.1')
  })
})
