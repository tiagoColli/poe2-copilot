import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Agent } from 'undici'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { withLogContext } from '../log-context.ts'
import { createLogger } from '../logger.ts'
import { capture, type Capture } from '../test-capture.ts'
import { createHttpClient } from './client.ts'
import { HttpAuthError } from './errors.ts'
import type { SourceSettings } from './sources.ts'

const sources = {
  local: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }] },
} satisfies Record<string, SourceSettings>

let server: Server
let base: string
let out: Capture

beforeEach(async () => {
  server = createServer((req, res) => {
    res.statusCode = req.url === '/denied' ? 401 : 200
    res.end('x'.repeat(256 * 1024))
  })
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  out = capture()
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
})

function client(dispatcher?: Agent) {
  return createHttpClient({
    config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30000 },
    logger: createLogger(
      { level: 'info', nodeEnv: 'test', secrets: {} },
      out.stream,
    ),
    sources,
    version: '0.0.0',
    ...(dispatcher === undefined ? {} : { dispatcher }),
  })
}

describe('real sockets', () => {
  test('keeps each request id when a keep-alive socket is reused', async () => {
    const http = client(new Agent({ connections: 1 }))
    for (const id of ['r1', 'r2', 'r3']) {
      const res = await withLogContext({ requestId: id }, () =>
        http.get('local', `${base}/x`),
      )
      await res.body.dump()
    }
    expect(out.lines().map(line => line.requestId)).toEqual(['r1', 'r2', 'r3'])
  })

  test('a 401 body is drained, so the only connection serves the next request', async () => {
    const agent = new Agent({ connections: 1, pipelining: 1 })
    const http = client(agent)
    await expect(http.get('local', `${base}/denied`)).rejects.toBeInstanceOf(
      HttpAuthError,
    )
    const res = await http.get('local', `${base}/x`)
    expect(res.statusCode).toBe(200)
    await res.body.dump()
    await agent.close()
  }, 3000)

  test('close() closes its own agent', async () => {
    const http = client()
    await (await http.get('local', `${base}/x`)).body.dump()
    await http.close()
    await expect(http.get('local', `${base}/x`)).rejects.toMatchObject({
      code: 'UND_ERR_DESTROYED',
    })
  })

  test('close() leaves an injected dispatcher open', async () => {
    const agent = new Agent()
    const http = client(agent)
    await http.close()
    const res = await http.get('local', `${base}/x`)
    expect(res.statusCode).toBe(200)
    await res.body.dump()
    await agent.close()
  })
})
