import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appVersion } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client'
import { MockAgent } from 'undici'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { createRuntime } from './runtime.ts'
import { start, type StartResult } from './start.ts'

const CONTACT = 'dev@example.com'
const ORIGIN = 'https://poe.ninja'
const PATH = '/poe2/api/economy/leagues'
const LEAGUES = [
  { id: 'Forbidden Rites', name: 'Forbidden Rites' },
  { id: 'Runes of Aldur', name: 'Runes of Aldur' },
  { id: 'Standard', name: 'Standard' },
]
const BODY = JSON.stringify(LEAGUES)

type Started = Extract<StartResult, { code: 0 }> & { port: number }

let root: string
let logs: Capture
let errors: string[]
let agent: MockAgent
let seen: Record<string, string | string[] | undefined>[]
let server: Started | undefined

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-economy-')))
  logs = capture()
  errors = []
  seen = []
  agent = new MockAgent()
  agent.disableNetConnect()
  server = undefined
})

afterEach(async () => {
  await server?.close()
  await agent.close()
  rmSync(root, { recursive: true, force: true })
})

function reply(body: string, headers: Record<string, string> = {}) {
  agent
    .get(ORIGIN)
    .intercept({ path: PATH, method: 'GET' })
    .reply(
      200,
      (request: { headers?: unknown }) => {
        seen.push(request.headers as Record<string, string>)
        return body
      },
      { headers: { 'content-type': 'application/json', ...headers } },
    )
}

async function serve(): Promise<Started> {
  const result = await start({
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      HTTP_PORT: '0',
      HTTP_CONTACT: CONTACT,
    },
    mode: 'http',
    root,
    destination: logs.stream,
    stderr: message => errors.push(message),
    createRuntime: runtimeOptions =>
      createRuntime({ ...runtimeOptions, dispatcher: agent }),
  })
  if (result.code !== 0 || result.port === undefined) {
    throw new Error(`server did not start: ${errors.join('\n')}`)
  }
  server = { ...result, port: result.port }
  return server
}

async function call(started: Started) {
  const response = await fetch(
    `http://127.0.0.1:${String(started.port)}/tools/economy_leagues`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    },
  )
  return { status: response.status, body: (await response.json()) as unknown }
}

async function mcpCall(started: Started) {
  const client = new Client({ name: 'test', version: '0.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(started.port)}/mcp`),
    ),
  )
  try {
    return await client.callTool({ name: 'economy_leagues', arguments: {} })
  } finally {
    await client.close()
  }
}

describe('economy_leagues through the real server', () => {
  test('economy_leagues over JSON HTTP: two calls make one request to poe.ninja with our User-Agent, and the second is a cache hit with the same fetchedAt', async () => {
    reply(BODY)
    const started = await serve()
    const first = await call(started)
    const second = await call(started)
    expect(first.status).toBe(200)
    expect(first.body).toEqual({
      result: {
        leagues: LEAGUES,
        sources: [
          {
            name: 'poe-ninja',
            endpoint: 'leagues',
            fetchedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/) as string,
          },
        ],
        origins: [
          {
            source: 'poe-ninja',
            fetchedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/) as string,
          },
        ],
      },
    })
    expect(
      Object.keys((first.body as { result: object }).result).sort(),
    ).toEqual(['leagues', 'origins', 'sources'])
    expect(second).toEqual(first)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.['user-agent']).toBe(
      `poe2-copilot/${appVersion()} (contact: ${CONTACT})`,
    )
    expect(
      logs.lines().filter(line => line.msg === 'http cache'),
    ).toContainEqual(
      expect.objectContaining({ cache: 'hit', source: 'poe-ninja' }),
    )
    expect(logs.lines().filter(line => line.msg === 'started')).toEqual([
      expect.objectContaining({ cache: 'memory' }),
    ])
  })

  test('economy_leagues over MCP HTTP returns the same leagues and sources as JSON HTTP', async () => {
    reply(BODY)
    const started = await serve()
    const viaMcp = await mcpCall(started)
    const viaJson = await call(started)
    expect(viaMcp.isError).toBeFalsy()
    expect(viaJson.body).toEqual({ result: viaMcp.structuredContent })
    expect(seen).toHaveLength(1)
  })

  test('economy_leagues dates the data by the response Age header', async () => {
    reply(BODY, { age: '120' })
    const started = await serve()
    const before = Date.now()
    const { body } = await call(started)
    const after = Date.now()
    const { result } = body as {
      result: { sources: { fetchedAt: string }[] }
    }
    const fetchedAt = new Date(result.sources[0]?.fetchedAt ?? '').getTime()
    expect(fetchedAt).toBeGreaterThanOrEqual(before - 121_000)
    expect(fetchedAt).toBeLessThanOrEqual(after - 119_000)
  })

  test('economy_leagues tells the caller poe-ninja changed its format, and not the URL', async () => {
    reply('[]')
    const started = await serve()
    const { status, body } = await call(started)
    expect(status).toBe(422)
    expect(body).toEqual({
      error: 'tool_error',
      message: 'poe-ninja changed its response format (leagues)',
    })
    expect(JSON.stringify(body)).not.toContain('poe.ninja/poe2')
  })
})
