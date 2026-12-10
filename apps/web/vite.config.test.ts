import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type ViteDevServer } from 'vite'
import { afterEach, describe, expect, test } from 'vitest'
import { chatTarget, DEFAULT_CHAT_PORT, readChatEnv } from './vite.config.ts'

describe('chatTarget', () => {
  test.each([
    [{}, 'http://127.0.0.1:8789'],
    [{ CHAT_PORT: '' }, 'http://127.0.0.1:8789'],
    [{ CHAT_PORT: '9000' }, 'http://127.0.0.1:9000'],
    [{ CHAT_PORT: '09000' }, 'http://127.0.0.1:9000'],
  ])('%j gives %s', (env, target) => {
    expect(chatTarget(env)).toBe(target)
  })

  test.each(['abc', '70000', '0', ' 9000'])('%j is refused', value => {
    expect(() => chatTarget({ CHAT_PORT: value })).toThrow(
      'CHAT_PORT must be a port number',
    )
  })

  test('the default port is the chat server default', () => {
    expect(DEFAULT_CHAT_PORT).toBe(8789)
  })
})

describe('dev proxy', () => {
  const open: { close: () => unknown }[] = []
  afterEach(async () => {
    for (const server of open.splice(0)) await server.close()
  })

  test('reads CHAT_PORT from the env dir with the CHAT_ prefix only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'chat-env-'))
    writeFileSync(join(dir, '.env'), 'CHAT_PORT=9000\nSECRET_KEY=hidden\n')
    expect(readChatEnv(dir, 'development')).toEqual({ CHAT_PORT: '9000' })
  })

  test('forwards /api to the chat server and keeps the path', async () => {
    const seen: (string | undefined)[] = []
    const stub: Server = createHttpServer((request, response) => {
      seen.push(request.url)
      response.end('from the chat server')
    })
    await new Promise<void>(resolve => stub.listen(0, '127.0.0.1', resolve))
    open.push({ close: () => stub.close() })
    process.env.CHAT_PORT = String((stub.address() as AddressInfo).port)

    const vite: ViteDevServer = await createServer({
      root: import.meta.dirname,
      configFile: join(import.meta.dirname, 'vite.config.ts'),
      server: { port: 0, host: '127.0.0.1', watch: null },
      logLevel: 'silent',
    })
    open.push(vite)
    try {
      await vite.listen()
      const address = vite.httpServer?.address() as AddressInfo
      const response = await fetch(
        `http://127.0.0.1:${String(address.port)}/api/health?x=1`,
      )
      expect(await response.text()).toBe('from the chat server')
      expect(seen).toEqual(['/api/health?x=1'])
    } finally {
      delete process.env.CHAT_PORT
    }
  })
})
