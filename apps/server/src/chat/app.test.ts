import { createLogger, loadConfig, loggerSettings } from '@poe2/core'
import { describe, expect, test } from 'vitest'
import { createChatApp, denyAll } from './app.ts'

const logger = createLogger(
  loggerSettings(loadConfig({ HTTP_CONTACT: 'dev@example.com' })),
  { write: () => undefined },
)

describe('createChatApp', () => {
  test('onStart and beforeClose run their hooks in order, once', async () => {
    const calls: string[] = []
    const app = createChatApp({
      logger,
      authorize: denyAll,
      routes: [],
      onStart: [
        () => {
          calls.push('start-1')
        },
        () => {
          calls.push('start-2')
        },
      ],
      beforeClose: [
        () => {
          calls.push('close-1')
        },
        () => {
          calls.push('close-2')
        },
      ],
    })
    await app.onStart()
    await app.onStart()
    await app.beforeClose()
    await app.beforeClose()
    expect(calls).toEqual(['start-1', 'start-2', 'close-1', 'close-2'])
  })

  test('with no hooks both resolve', async () => {
    const app = createChatApp({ logger, authorize: denyAll, routes: [] })
    await expect(app.onStart()).resolves.toBeUndefined()
    await expect(app.beforeClose()).resolves.toBeUndefined()
  })

  test('denyAll answers 401 to every request, unknown paths too', async () => {
    const app = createChatApp({ logger, authorize: denyAll, routes: [] })
    const written: number[] = []
    const res = {
      headersSent: false,
      writableEnded: false,
      writeHead(status: number) {
        written.push(status)
        this.headersSent = true
        return this
      },
      end() {
        return this
      },
    }
    await app.api(
      { method: 'GET', headers: {} } as never,
      res as never,
      new URL('/api/anything', 'http://x'),
    )
    expect(written).toEqual([401])
  })
})
