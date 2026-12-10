import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findRepoRoot } from '@poe2/core'
import { Client, LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { closed, collect, waitForLine } from './test-process.ts'
import { startSourceServer, type SourceServer } from './test-source-server.ts'

type ServerEntry = { command: string; args: string[] }

function requireRepoRoot(): string {
  const root = findRepoRoot()
  if (root === undefined) throw new Error('repo root not found')
  return root
}

const repoRoot = requireRepoRoot()
const mcpJson = JSON.parse(
  readFileSync(join(repoRoot, '.mcp.json'), 'utf8'),
) as { mcpServers: { poe2: ServerEntry } }
const entry = mcpJson.mcpServers.poe2

let dir: string
let envFile: string
let children: ChildProcess[]

function tracked<C extends ChildProcess>(child: C): C {
  children.push(child)
  return child
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-stdio-')))
  envFile = join(dir, 'test.env')
  writeFileSync(envFile, '')
  children = []
})

afterEach(() => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
    }
  }
  rmSync(dir, { recursive: true, force: true })
})

function childEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  delete env.DATABASE_URL
  delete env.TEST_DATABASE_URL
  return {
    ...env,
    NODE_ENV: 'test',
    ENV_FILE: envFile,
    HTTP_CONTACT: 'dev@example.com',
    ...extra,
  }
}

async function connect(extra: Record<string, string> = {}) {
  const transport = new StdioClientTransport({
    command: entry.command,
    args: entry.args,
    cwd: repoRoot,
    env: childEnv(extra),
    stderr: 'pipe',
  })
  let stderr = ''
  transport.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString()
  })
  const client = new Client({ name: 'test', version: '0.0.0' })
  await client.connect(transport)
  return { client, stderr: () => stderr }
}

function rpc(id: number | undefined, method: string, params: object = {}) {
  const message = { jsonrpc: '2.0', method, params }
  return `${JSON.stringify(id === undefined ? message : { ...message, id })}\n`
}

describe('stdio server', { timeout: 30_000 }, () => {
  test('starts the server from the .mcp.json command at the repo root and calls ping', async () => {
    const { client } = await connect()
    try {
      const { tools } = await client.listTools()
      expect(tools.map(t => t.name)).toContain('ping')
      const result = await client.callTool({
        name: 'ping',
        arguments: { message: 'hi' },
      })
      expect(result.structuredContent).toMatchObject({
        pong: true,
        message: 'hi',
      })
    } finally {
      await client.close()
    }
  })

  test('a stdio call logs transport mcp-stdio on stderr', async () => {
    const { client, stderr } = await connect({ LOG_LEVEL: 'info' })
    try {
      await client.callTool({ name: 'ping', arguments: { message: 'S-77x' } })
      await client.listTools()
    } finally {
      await client.close()
    }
    const lines = stderr()
      .split('\n')
      .filter(line => line.startsWith('{'))
      .map(line => JSON.parse(line) as Record<string, unknown>)
    expect(lines).toContainEqual(expect.objectContaining({ msg: 'started' }))
    expect(lines).toContainEqual(
      expect.objectContaining({
        msg: 'tool call',
        tool: 'ping',
        transport: 'mcp-stdio',
        ok: true,
        requestId: expect.any(String) as string,
      }),
    )
    expect(stderr()).not.toContain('S-77x')
  })

  test('answers an unknown tool with a protocol error and keeps serving', async () => {
    const { client, stderr } = await connect({ LOG_LEVEL: 'info' })
    try {
      await expect(
        client.callTool({ name: 'nope', arguments: {} }),
      ).rejects.toThrow('Tool nope not found')
      const result = await client.callTool({ name: 'ping', arguments: {} })
      expect(result.structuredContent).toMatchObject({ pong: true })
    } finally {
      await client.close()
    }
    expect(stderr()).not.toMatch(/"tool":"nope"/)
  })

  test('answers invalid input with our own message', async () => {
    const { client } = await connect()
    try {
      const result = await client.callTool({
        name: 'ping',
        arguments: { message: 98765 },
      })
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toMatch(/Invalid input: message: /)
      expect(JSON.stringify(result)).not.toContain('98765')
    } finally {
      await client.close()
    }
  })

  test('with NODE_ENV=development and LOG_LEVEL=debug every stdout line is JSON-RPC and logs reach stderr', async () => {
    const child = tracked(
      spawn(entry.command, entry.args, {
        cwd: repoRoot,
        env: childEnv({ NODE_ENV: 'development', LOG_LEVEL: 'debug' }),
        stdio: ['pipe', 'pipe', 'pipe'],
      }),
    )
    const stdout = collect(child.stdout)
    const stderr = collect(child.stderr)
    const exit = closed(child, 10_000)
    child.stdin.write(
      rpc(1, 'initialize', {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'raw', version: '0' },
      }) +
        rpc(undefined, 'notifications/initialized') +
        rpc(2, 'tools/call', { name: 'ping', arguments: { message: 'hi' } }),
    )
    await waitForLine(
      child,
      stdout,
      line => (JSON.parse(line) as { id?: number }).id === 2,
    )
    child.stdin.end()
    expect(await exit).toBe(0)

    expect(stdout.lines().length).toBeGreaterThanOrEqual(2)
    for (const line of stdout.lines()) {
      expect(JSON.parse(line)).toHaveProperty('jsonrpc', '2.0')
    }
    expect(stderr.text()).toContain('started')
    expect(stderr.text()).toContain('tool call')
  })

  test('exits 0 when stdin closes', async () => {
    const child = tracked(
      spawn(entry.command, entry.args, {
        cwd: repoRoot,
        env: childEnv(),
        stdio: ['pipe', 'pipe', 'ignore'],
      }),
    )
    const stdout = collect(child.stdout)
    const exit = closed(child, 10_000)
    child.stdin.write(
      rpc(1, 'initialize', {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'raw', version: '0' },
      }),
    )
    await waitForLine(child, stdout, line => line.includes('"id":1'))
    child.stdin.end()
    expect(await exit).toBe(0)
  })

  test('exits 1 on an invalid LOG_LEVEL with nothing on stdout', () => {
    writeFileSync(envFile, 'LOG_LEVEL=nope-q4\n')
    const env = childEnv()
    delete env.LOG_LEVEL
    const result = spawnSync(entry.command, entry.args, {
      cwd: repoRoot,
      env,
      input: '',
      encoding: 'utf8',
      timeout: 20_000,
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('LOG_LEVEL: ')
    expect(result.stderr).not.toContain('nope-q4')
    expect(result.stdout).toBe('')
  })
})

describe('stdio server with the test tools', { timeout: 30_000 }, () => {
  const testEntry = join(repoRoot, 'apps', 'server', 'src', 'test-stdio.ts')
  let source: SourceServer

  beforeEach(async () => {
    source = await startSourceServer()
  })

  afterEach(async () => {
    await source.close()
  })

  const originArgs = () => [`--demo=${source.base}`, `--demo2=${source.base}`]

  function spawnTestServer(
    args: string[] = [],
    env: Record<string, string> = {},
  ) {
    const child = tracked(
      spawn(process.execPath, [testEntry, ...originArgs(), ...args], {
        cwd: repoRoot,
        env: childEnv({ LOG_LEVEL: 'info', ...env }),
        stdio: ['pipe', 'pipe', 'pipe'],
      }),
    )
    return {
      child,
      stdout: collect(child.stdout),
      stderr: collect(child.stderr),
      exit: closed(child, 10_000),
    }
  }

  const initialize =
    rpc(1, 'initialize', {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'raw', version: '0' },
    }) + rpc(undefined, 'notifications/initialized')

  function logged(lines: string[], msg: string) {
    return lines
      .filter(line => line.startsWith('{'))
      .map(line => JSON.parse(line) as Record<string, unknown>)
      .filter(line => line.msg === msg)
  }

  function answer(lines: string[], id: number) {
    const found = lines
      .map(line => JSON.parse(line) as { id?: number; result?: unknown })
      .find(message => message.id === id)
    return found?.result as { structuredContent?: unknown; isError?: boolean }
  }

  test('a tool reaches the source over stdio, with the User-Agent', async () => {
    const { child, stdout, exit } = spawnTestServer()
    child.stdin.write(
      initialize +
        rpc(2, 'tools/call', {
          name: 'fetch-demo',
          arguments: { base: source.base },
        }),
    )
    await waitForLine(child, stdout, line => line.includes('"id":2'))
    child.stdin.end()
    await exit
    expect(answer(stdout.lines(), 2).structuredContent).toEqual({
      data: [{ id: 'a' }],
      cache: 'miss',
    })
    expect(source.seen).toHaveLength(1)
    expect(source.seen[0]?.userAgent).toMatch(
      /^poe2-copilot\/\S+ \(contact: dev@example\.com\)$/,
    )
  })

  test('closes the runtime once and exits 0 when stdin closes after a source call', async () => {
    const { child, stdout, stderr, exit } = spawnTestServer()
    child.stdin.write(
      initialize +
        rpc(2, 'tools/call', {
          name: 'fetch-demo',
          arguments: { base: source.base },
        }),
    )
    await waitForLine(child, stdout, line => line.includes('"id":2'))
    expect(stderr.text()).not.toContain('runtime closed')
    child.stdin.end()
    expect(await exit).toBe(0)
    expect(answer(stdout.lines(), 2).isError).toBeFalsy()
    expect(
      stderr.lines().filter(line => line === 'runtime closed'),
    ).toHaveLength(1)
    expect(stderr.text()).not.toContain('runtime close failed')
    expect(logged(stderr.lines(), 'started')).toEqual([
      expect.objectContaining({ cache: 'memory' }),
    ])
  })

  test('a runtime close that fails when stdin closes is logged, and the server still exits 0', async () => {
    const { child, stdout, stderr, exit } = spawnTestServer(['--close-fails'])
    child.stdin.write(initialize)
    await waitForLine(child, stdout, line => line.includes('"id":1'))
    child.stdin.end()
    expect(await exit).toBe(0)
    expect(logged(stderr.lines(), 'runtime close failed')).toEqual([
      expect.objectContaining({
        level: 50,
        err: expect.objectContaining({
          message: 'close failed on request',
        }) as object,
      }),
    ])
  })
  const USER_ID = '0190f3a2-7c1e-7a2b-8f00-123456789abc'

  async function callOver(
    name: string,
    env: Record<string, string>,
    args: string[] = [],
  ) {
    const { child, stdout, exit } = spawnTestServer(args, env)
    child.stdin.write(
      initialize + rpc(2, 'tools/call', { name, arguments: {} }),
    )
    await waitForLine(child, stdout, line => line.includes('"id":2'))
    child.stdin.end()
    await exit
    return answer(stdout.lines(), 2) as {
      structuredContent?: unknown
      isError?: boolean
      content?: { text: string }[]
    }
  }

  test('the configured local user reaches the tool over stdio', async () => {
    const result = await callOver('whoami', { LOCAL_USER_ID: USER_ID })
    expect(result.structuredContent).toEqual({ id: USER_ID, role: 'admin' })
  })

  test('without a local user, requireUser fails safely over stdio', async () => {
    const result = await callOver('whoami', {})
    expect(result.isError).toBe(true)
    expect(result.content?.[0]?.text).toBe(
      'This tool needs a signed-in user, and this caller has none',
    )
  })

  test('a chat-only tool is not listed and not run over stdio, even with a local user', async () => {
    const { child, stdout, exit } = spawnTestServer(['--chat-tool'], {
      LOCAL_USER_ID: USER_ID,
    })
    child.stdin.write(
      initialize +
        rpc(2, 'tools/list') +
        rpc(3, 'tools/call', { name: 'chat-only', arguments: {} }),
    )
    await waitForLine(child, stdout, line => line.includes('"id":3'))
    child.stdin.end()
    await exit
    const listed = (
      answer(stdout.lines(), 2) as unknown as { tools: { name: string }[] }
    ).tools
    expect(listed.map(tool => tool.name)).not.toContain('chat-only')
    expect(listed.map(tool => tool.name)).toContain('whoami')
    const refused = stdout
      .lines()
      .map(
        line =>
          JSON.parse(line) as {
            id?: number
            error?: unknown
            result?: { isError?: boolean }
          },
      )
      .find(message => message.id === 3)
    expect(
      refused?.error !== undefined || refused?.result?.isError === true,
    ).toBe(true)
  })
})
