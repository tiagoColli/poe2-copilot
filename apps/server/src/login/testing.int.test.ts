import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createLogger } from '@poe2/core'
import { createDb, migrateDatabase, type DbHandle } from '@poe2/db'
import {
  createScratchDatabase,
  DROP_DATABASE_MS,
  type ScratchDatabase,
} from '@poe2/db/testing'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { createGate } from './gate.ts'
import { createTestAuth, type TestAuth } from './testing.ts'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let scratch: ScratchDatabase | undefined
let handle: DbHandle
let test_: TestAuth

beforeAll(async () => {
  scratch = await createScratchDatabase()
  await migrateDatabase(scratch.url)
  handle = createDb(scratch.url)
  test_ = createTestAuth({ db: handle.db })
})

afterAll(async () => {
  try {
    await (handle as DbHandle | undefined)?.close()
  } finally {
    await scratch?.drop()
  }
}, DROP_DATABASE_MS)

describe('signInAs', () => {
  test('returns a cookie that passes the gate and the origin guard', async () => {
    const { cookie, headers } = await test_.signInAs({
      email: 'friend@example.com',
    })
    expect(cookie).toContain('=')
    const gate = createGate({
      auth: test_.auth,
      publicOrigin: new URL(test_.config.PUBLIC_BASE_URL ?? '').origin,
      logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
    })
    const seen: unknown[] = []
    const server = createServer((req, res) => {
      void gate(req, res, 'session').then(user => {
        seen.push(user)
        if (!res.writableEnded) res.end()
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as AddressInfo
      const response = await fetch(`http://127.0.0.1:${String(port)}/x`, {
        method: 'POST',
        headers: { ...headers, 'sec-fetch-site': 'same-origin' },
      })
      expect(response.status).toBe(200)
      expect(seen[0]).toMatchObject({ role: 'member' })
    } finally {
      server.close()
    }
  })
})
