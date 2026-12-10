import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLogger, loadConfig, loggerSettings } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'
import { sendJson } from '../http-json.ts'
import {
  CONTENT_SECURITY_POLICY,
  createChatServer,
  type ApiHandler,
} from './http.ts'
import { loadWebFiles } from './web-files.ts'

type Reply = {
  status: number
  headers: Record<string, string | string[] | undefined>
  text: string
}

let dist: string
let logs: Capture
const servers: Server[] = []

beforeAll(() => {
  dist = mkdtempSync(join(tmpdir(), 'poe2-chat-dist-'))
  mkdirSync(join(dist, 'assets'))
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>app</title>')
  writeFileSync(join(dist, 'assets/app-abc123.js'), 'export {}')
  writeFileSync(join(dist, 'assets/app-abc123.css'), 'body{}')
  writeFileSync(join(dist, 'favicon.svg'), '<svg/>')
})

afterAll(() => {
  rmSync(dist, { recursive: true, force: true })
})

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise(resolve => server.close(resolve))
  }
})

async function serve(
  options: { api?: ApiHandler; web?: boolean } = {},
): Promise<number> {
  logs = capture()
  const web = options.web === false ? undefined : loadWebFiles(dist)
  const server = createChatServer({
    logger: createLogger(
      loggerSettings(
        loadConfig({ HTTP_CONTACT: 'dev@example.com', NODE_ENV: 'test' }),
      ),
      logs.stream,
    ),
    ...(web && { web }),
    ...(options.api && { api: options.api }),
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

function send(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method, path, headers },
      res => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('close', () => {
          reject(new Error('response closed early'))
        })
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
    req.end()
  })
}

describe('static files', () => {
  test('serves the page and falls back to it for a client route', async () => {
    const port = await serve()
    for (const path of ['/', '/index.html', '/chats/abc', '/apix', '/health']) {
      const reply = await send(port, 'GET', path)
      expect(reply.status, path).toBe(200)
      expect(reply.text, path).toContain('<title>app</title>')
      expect(reply.headers['cache-control'], path).toBe('no-cache')
    }
  })

  test('answers a missing asset with 404, not the page', async () => {
    const port = await serve()
    for (const path of ['/assets/missing.js', '/chats/a.b']) {
      const reply = await send(port, 'GET', path)
      expect(reply.status, path).toBe(404)
      expect(reply.text, path).not.toContain('<title>')
    }
  })

  test('caches hashed assets for a year and the page not at all', async () => {
    const port = await serve()
    const script = await send(port, 'GET', '/assets/app-abc123.js')
    expect(script.status).toBe(200)
    expect(script.headers['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    )
    expect(script.headers['content-type']).toMatch(/javascript/)
    const icon = await send(port, 'GET', '/favicon.svg')
    expect(icon.headers['cache-control']).toBe('no-cache')
  })

  test('answers a matching If-None-Match with 304, the policy and no body', async () => {
    const port = await serve()
    const first = await send(port, 'GET', '/')
    const etag = String(first.headers.etag)
    const second = await send(port, 'GET', '/', { 'If-None-Match': etag })
    expect(second.status).toBe(304)
    expect(second.text).toBe('')
    expect(second.headers['content-security-policy']).toBe(
      CONTENT_SECURITY_POLICY,
    )
  })

  test.each([
    ['POST', '/'],
    ['PUT', '/chats/abc'],
    ['DELETE', '/chats/abc'],
  ])('answers %s %s with 405', async (method, path) => {
    const port = await serve()
    const reply = await send(port, method, path)
    expect(reply.status).toBe(405)
    expect(reply.headers.allow).toBe('GET, HEAD')
  })

  test.each([
    '/%2e%2e/package.json',
    '/..%2fpackage.json',
    '/.env',
    '/.git/config',
  ])('never returns a file outside the folder for %s', async path => {
    const port = await serve()
    const reply = await send(port, 'GET', path)
    expect(reply.text).not.toContain('"name"')
    expect(reply.text).not.toContain('[core]')
    expect(reply.status).toBeLessThan(500)
  })

  test('survives a bad escape', async () => {
    const port = await serve()
    const reply = await send(port, 'GET', '/%E0%A4%A')
    expect(reply.status).toBeLessThan(500)
  })

  test('HEAD / has the headers and no body', async () => {
    const port = await serve()
    const reply = await send(port, 'HEAD', '/')
    expect(reply.status).toBe(200)
    expect(reply.text).toBe('')
  })

  test('without a build, the page is 404 and the API still answers', async () => {
    const port = await serve({ web: false })
    expect((await send(port, 'GET', '/')).status).toBe(404)
    expect((await send(port, 'GET', '/api/health')).status).toBe(200)
  })
})

describe('/api', () => {
  test('answers /api/health', async () => {
    const port = await serve()
    const reply = await send(port, 'GET', '/api/health')
    expect(reply.status).toBe(200)
    expect(JSON.parse(reply.text)).toEqual({ status: 'ok' })
    expect(reply.headers['cache-control']).toBe('no-store')
    const head = await send(port, 'HEAD', '/api/health')
    expect(head.status).toBe(200)
    expect(head.text).toBe('')
  })

  test('answers POST /api/health with 405', async () => {
    const port = await serve()
    const reply = await send(port, 'POST', '/api/health')
    expect(reply.status).toBe(405)
    expect(reply.headers.allow).toBe('GET, HEAD')
  })

  test('answers an unknown /api path with JSON 404', async () => {
    const port = await serve()
    for (const path of ['/api', '/api/', '/api/x', '/api/health/']) {
      const reply = await send(port, 'GET', path)
      expect(reply.status, path).toBe(404)
      expect(reply.headers['content-type'], path).toMatch(/application\/json/)
      expect(JSON.parse(reply.text), path).toEqual({ error: 'not_found' })
    }
  })

  test('hands other /api requests to the handler with the URL parsed once', async () => {
    const seen: URL[] = []
    const port = await serve({
      api: (_req, res, url) => {
        seen.push(url)
        sendJson(res, 200, { got: url.pathname })
      },
    })
    const reply = await send(port, 'GET', '/api/x?y=1')
    expect(JSON.parse(reply.text)).toEqual({ got: '/api/x' })
    expect(seen[0]?.search).toBe('?y=1')
    await send(port, 'GET', '/api/health')
    expect(seen).toHaveLength(1)
  })

  test('classifies by the normalised path', async () => {
    const seen: string[] = []
    const port = await serve({
      api: (_req, res, url) => {
        seen.push(url.pathname)
        sendJson(res, 200, {})
      },
    })
    const health = await send(port, 'GET', '/x/../api/health')
    expect(JSON.parse(health.text)).toEqual({ status: 'ok' })
    await send(port, 'GET', '/x/../api/y')
    expect(seen).toEqual(['/api/y'])
  })

  test('keeps the prefix case-sensitive', async () => {
    const port = await serve()
    const reply = await send(port, 'GET', '/API/health')
    expect(reply.text).toContain('<title>app</title>')
  })

  test.each(['//evil.example/api/x', '*'])(
    'refuses the request target %s with 400',
    async target => {
      const port = await serve()
      const reply = await send(port, 'GET', target)
      expect(reply.status).toBe(400)
    },
  )

  test('answers 500 and logs once when the handler throws', async () => {
    const port = await serve({
      api: () => {
        throw new Error('boom')
      },
    })
    const reply = await send(port, 'GET', '/api/x')
    expect(reply.status).toBe(500)
    expect(JSON.parse(reply.text)).toEqual({ error: 'internal' })
    expect(logs.lines().filter(line => line.level === 50)).toHaveLength(1)
  })

  test('destroys the response when the handler throws after sending headers', async () => {
    const port = await serve({
      api: (_req, res) => {
        res.writeHead(200)
        res.write('partial')
        throw new Error('late')
      },
    })
    await expect(send(port, 'GET', '/api/x')).rejects.toThrow()
  })
})

describe('content security policy', () => {
  test('is on every response', async () => {
    const port = await serve({
      api: () => {
        throw new Error('boom')
      },
    })
    const replies = await Promise.all([
      send(port, 'GET', '/'),
      send(port, 'GET', '/chats/abc'),
      send(port, 'GET', '/assets/app-abc123.js'),
      send(port, 'GET', '/api/health'),
      send(port, 'POST', '/api/health'),
      send(port, 'GET', '/api/x'),
      send(port, 'POST', '/'),
      send(port, 'GET', '/assets/missing.js'),
    ])
    for (const reply of replies) {
      expect(reply.headers['content-security-policy']).toBe(
        CONTENT_SECURITY_POLICY,
      )
    }
  })

  test('allows its own origin only', () => {
    const directives = new Map(
      CONTENT_SECURITY_POLICY.split(';').map(part => {
        const [name = '', ...sources] = part.trim().split(/\s+/)
        return [name, sources] as const
      }),
    )
    for (const name of ['script-src', 'style-src', 'img-src', 'connect-src']) {
      expect(directives.get(name), name).toEqual(["'self'"])
    }
    expect(directives.get('frame-ancestors')).toEqual(["'none'"])
    expect(CONTENT_SECURITY_POLICY).not.toMatch(
      /\*|data:|https?:|unsafe-inline|unsafe-eval/,
    )
  })
})
