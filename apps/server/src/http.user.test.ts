import { afterEach, describe, expect, test } from 'vitest'
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client'
import { capture } from '@poe2/core/testing'
import { start } from './start.ts'
import { testChatRegistry } from './test-tools.ts'

const ID = '0190f3a2-7c1e-7a2b-8f00-123456789abc'
const TOKEN = 'a1b2c3d4'.repeat(8)
const NO_USER = 'This tool needs a signed-in user, and this caller has none'

const closers: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(closers.splice(0).map(close => close()))
})

async function serve(env: Record<string, string>) {
  const logs = capture()
  const result = await start({
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      HTTP_PORT: '0',
      HTTP_CONTACT: 'dev@example.com',
      ...env,
    },
    mode: 'http',
    destination: logs.stream,
    registry: testChatRegistry,
  })
  if (result.code !== 0 || result.port === undefined) {
    throw new Error('server did not start')
  }
  closers.push(result.close)
  const base = `http://127.0.0.1:${String(result.port)}`
  const headers: Record<string, string> = env.HOSTED
    ? { Authorization: `Bearer ${TOKEN}` }
    : {}
  return {
    base,
    logs,
    post: (path: string) =>
      fetch(base + path, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: '{}',
      }),
    get: (path: string) => fetch(base + path, { headers }),
  }
}

describe('the local user over HTTP', () => {
  test('a configured local user reaches the tool, as admin unless the role says otherwise', async () => {
    const server = await serve({ LOCAL_USER_ID: ID })
    const reply = await server.post('/tools/whoami')
    expect(reply.status).toBe(200)
    expect(await reply.json()).toEqual({ result: { id: ID, role: 'admin' } })

    const member = await serve({ LOCAL_USER_ID: ID, LOCAL_USER_ROLE: 'member' })
    expect(await (await member.post('/tools/whoami')).json()).toEqual({
      result: { id: ID, role: 'member' },
    })
  })

  test('without a local user, requireUser fails with its safe message', async () => {
    const server = await serve({})
    const reply = await server.post('/tools/whoami')
    expect(reply.status).toBe(422)
    expect(await reply.json()).toEqual({
      error: 'tool_error',
      message: NO_USER,
    })
  })

  test('a hosted server ignores LOCAL_USER_ID, warns and never logs the id', async () => {
    const server = await serve({
      LOCAL_USER_ID: ID,
      HOSTED: 'true',
      SERVER_TOKEN: TOKEN,
    })
    expect((await server.post('/tools/whoami')).status).toBe(422)
    const warning = server.logs.lines().find(line => line.level === 40)
    expect(warning?.msg).toMatch(/LOCAL_USER_ID/)
    expect(server.logs.text()).not.toContain(ID)
  })
})

describe('the HTTP surface', () => {
  test.each([
    ['without a local user', {}],
    ['with a local user', { LOCAL_USER_ID: ID }],
  ])('a chat-only tool is not listed and not run, %s', async (_name, env) => {
    const server = await serve(env)
    const tools = (await (await server.get('/tools')).json()) as {
      name: string
    }[]
    expect(tools.map(tool => tool.name)).not.toContain('chat-only')
    expect(tools.map(tool => tool.name)).toContain('whoami')

    const reply = await server.post('/tools/chat-only')
    expect(reply.status).toBe(404)
    expect(await reply.json()).toEqual({ error: 'unknown_tool' })
  })

  test('MCP lists no chat-only tool and refuses a call to it', async () => {
    const server = await serve({ LOCAL_USER_ID: ID })
    const client = new Client({ name: 'test', version: '0.0.0' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`)),
    )
    try {
      const { tools } = await client.listTools()
      expect(tools.map(tool => tool.name)).not.toContain('chat-only')
      const refused = await client
        .callTool({ name: 'chat-only', arguments: {} })
        .then(
          result => result.isError === true,
          () => true,
        )
      expect(refused).toBe(true)
    } finally {
      await client.close()
    }
  })

  test('MCP over HTTP carries the local user too', async () => {
    const server = await serve({ LOCAL_USER_ID: ID })
    const client = new Client({ name: 'test', version: '0.0.0' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`)),
    )
    try {
      const result = await client.callTool({ name: 'whoami', arguments: {} })
      expect(result.structuredContent).toEqual({ id: ID, role: 'admin' })
    } finally {
      await client.close()
    }
  })
})
