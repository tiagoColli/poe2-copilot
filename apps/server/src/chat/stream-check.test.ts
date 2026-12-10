import { afterEach, describe, expect, test } from 'vitest'
import {
  STREAM_CHECK_DEFAULTS,
  STREAM_CHECK_LIMITS,
  streamCheckQuery,
  streamCheckRoute,
} from './stream-check.ts'
import { asUser, startTestChat, type TestChat } from './test-server.ts'

let chat: TestChat | undefined
afterEach(async () => {
  await chat?.close()
  chat = undefined
})

async function server() {
  chat = await startTestChat({
    routes: [streamCheckRoute({ keepAliveMs: 30 })],
  })
  return chat.url
}

const admin = asUser({ id: 'a', role: 'admin' })
const member = asUser({ id: 'm', role: 'member' })

describe('the stream-check route', () => {
  test('is silent, then streams with keep-alive comments in between and ends with [DONE]', async () => {
    const url = await server()
    const response = await fetch(
      `${url}/api/admin/stream-check?silentMs=200&totalMs=400`,
      { headers: admin },
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-encoding')).toBe('none')
    const body = await response.text()
    const comments = body.split('\n').filter(line => line === ': keep-alive')
    expect(comments.length).toBeGreaterThan(1)
    expect(body.indexOf(': keep-alive')).toBeLessThan(
      body.indexOf('text-delta'),
    )
    expect(body.trim().endsWith('data: [DONE]')).toBe(true)
  })

  test('a member gets 403 and no session gets 401', async () => {
    const url = await server()
    expect(
      (await fetch(`${url}/api/admin/stream-check`, { headers: member }))
        .status,
    ).toBe(403)
    expect((await fetch(`${url}/api/admin/stream-check`)).status).toBe(401)
  })

  test('only one check runs at a time', async () => {
    const url = await server()
    const first = fetch(
      `${url}/api/admin/stream-check?silentMs=300&totalMs=500`,
      { headers: admin },
    )
    await new Promise(resolve => setTimeout(resolve, 100))
    const second = await fetch(`${url}/api/admin/stream-check`, {
      headers: admin,
    })
    expect(second.status).toBe(409)
    await (await first).text()
  })

  test('the values default and are clamped to their limits', () => {
    expect(streamCheckQuery.parse({})).toEqual(STREAM_CHECK_DEFAULTS)
    expect(
      streamCheckQuery.parse({ silentMs: '999999', totalMs: '9999999' }),
    ).toEqual(STREAM_CHECK_LIMITS)
    expect(() => streamCheckQuery.parse({ silentMs: '-1' })).toThrow()
  })
})
