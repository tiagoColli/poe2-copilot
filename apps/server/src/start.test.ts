import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { loadConfig } from '@poe2/core'
import { loginEnv } from './login/testing.ts'
import { localUser, start } from './start.ts'

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-start-')))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function sink() {
  const state = { out: '', errors: [] as string[] }
  const destination = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      state.out += chunk.toString()
      callback()
    },
  })
  const stderr = (message: string) => {
    state.errors.push(message)
  }
  return { state, destination, stderr }
}

const CONTACT = { HTTP_CONTACT: 'dev@example.com' }

async function run(env: Record<string, string | undefined>) {
  const { state, destination, stderr } = sink()
  const result = await start({
    env: { HTTP_PORT: '0', ...CONTACT, ...env },
    mode: 'http',
    root,
    destination,
    stderr,
  })
  if (result.code === 0) await result.close()
  return { code: result.code, out: state.out, err: state.errors.join('\n') }
}

describe('start', () => {
  test('logs one started line with the env file path', async () => {
    writeFileSync(join(root, '.env'), 'LOG_LEVEL=info\n')
    const { code, out, err } = await run({ NODE_ENV: 'test' })
    expect(code).toBe(0)
    expect(err).toBe('')
    const lines = out.trim().split('\n')
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      msg: 'started',
      level: 30,
      envFile: join(root, '.env'),
    })
  })

  test('logs envFile null when there is no .env', async () => {
    const { code, out } = await run({ NODE_ENV: 'test' })
    expect(code).toBe(0)
    expect(JSON.parse(out)).toMatchObject({ msg: 'started', envFile: null })
  })

  test('returns 1 and prints the ConfigError without creating a logger', async () => {
    const { code, out, err } = await run({
      NODE_ENV: 'test',
      LOG_LEVEL: 'nope-z9',
    })
    expect(code).toBe(1)
    expect(err).toMatch(/^Invalid configuration:\n {2}LOG_LEVEL: /)
    expect(err).not.toContain('nope-z9')
    expect(out).toBe('')
  })

  test('reads .env from the given root', async () => {
    writeFileSync(join(root, '.env'), 'LOG_LEVEL=nope-z9\n')
    const { code, out, err } = await run({ NODE_ENV: 'test' })
    expect(code).toBe(1)
    expect(err).toContain('LOG_LEVEL: ')
    expect(err).not.toContain('nope-z9')
    expect(out).toBe('')
  })

  test('applies a valid value from .env', async () => {
    writeFileSync(join(root, '.env'), 'NODE_ENV=development\n')
    const { code, out } = await run({})
    expect(code).toBe(0)
    expect(out).toContain('started')
    expect(out.startsWith('{')).toBe(false)
  })

  test('returns 1 and names ENV_FILE when it cannot be read', async () => {
    mkdirSync(join(root, 'folder.env'))
    const { code, out, err } = await run({
      NODE_ENV: 'test',
      ENV_FILE: 'folder.env',
    })
    expect(code).toBe(1)
    expect(err).toBe(
      `ENV_FILE: cannot read ${join(root, 'folder.env')} (EISDIR)`,
    )
    expect(out).toBe('')
  })

  test('returns 1 and names ENV_FILE when it is missing', async () => {
    const { code, out, err } = await run({
      NODE_ENV: 'test',
      ENV_FILE: 'missing.env',
    })
    expect(code).toBe(1)
    expect(err).toBe(`ENV_FILE: file not found: ${join(root, 'missing.env')}`)
    expect(out).toBe('')
  })

  test('a non-config error prints its stack and returns 1', async () => {
    mkdirSync(join(root, '.env'))
    const { code, out, err } = await run({ NODE_ENV: 'test' })
    expect(code).toBe(1)
    expect(err).toContain('EISDIR')
    expect(err).toMatch(/\n\s+at /)
    expect(out).toBe('')
  })

  test.each(['DATABASE_URL', 'TEST_DATABASE_URL'])(
    'a non-config error prints a scrubbed stack and returns 1 (%s)',
    async key => {
      const url = 'postgres://poe2:pw-start-58@db.example:5432/poe2_dev'
      const destination = new Writable({
        write() {
          throw new Error(`cannot reach ${url}`)
        },
      })
      const errors: string[] = []
      const result = await start({
        env: { ...CONTACT, NODE_ENV: 'test', HTTP_PORT: '0', [key]: url },
        mode: 'http',
        root,
        destination,
        stderr: message => errors.push(message),
      })
      const err = errors.join('\n')
      expect(result.code).toBe(1)
      expect(err).toContain('cannot reach [REDACTED]')
      expect(err).toMatch(/\n\s+at /)
      expect(err).not.toContain(url)
      expect(err).not.toContain('pw-start-58')
    },
  )

  test('starts without DATABASE_URL', async () => {
    const { code, err } = await run({ NODE_ENV: 'test' })
    expect(code).toBe(0)
    expect(err).toBe('')
  })
})

describe('the worker and the tools server', () => {
  test('start without any login key', async () => {
    const { code, err } = await run({ NODE_ENV: 'test' })
    expect(code).toBe(0)
    expect(err).toBe('')
  })
})

describe('start in http mode', () => {
  test('listens on a free port on 127.0.0.1 and logs the url', async () => {
    const { state, destination, stderr } = sink()
    const result = await start({
      env: { ...CONTACT, NODE_ENV: 'test', HTTP_PORT: '0' },
      mode: 'http',
      root,
      destination,
      stderr,
    })
    if (result.code !== 0) throw new Error(state.errors.join('\n'))
    try {
      expect(result.port).toBeGreaterThan(0)
      expect(JSON.parse(state.out)).toMatchObject({
        msg: 'started',
        url: `http://127.0.0.1:${String(result.port)}`,
      })
      const res = await fetch(`http://127.0.0.1:${String(result.port)}/tools`)
      expect(res.status).toBe(200)
    } finally {
      await result.close()
    }
  })

  test('binds 127.0.0.1 only', async () => {
    const { state, destination } = sink()
    const result = await start({
      env: { ...CONTACT, NODE_ENV: 'test', HTTP_PORT: '0' },
      mode: 'http',
      root,
      destination,
    })
    if (result.code !== 0) throw new Error('start failed')
    await result.close()
    const started = JSON.parse(state.out) as { url: string }
    expect(new URL(started.url).hostname).toBe('127.0.0.1')
  })

  test('returns 1 and names HTTP_PORT when the port is taken', async () => {
    const taken = createServer()
    await new Promise<void>(resolve => taken.listen(0, '127.0.0.1', resolve))
    const { port } = taken.address() as AddressInfo
    try {
      const { code, out, err } = await run({
        NODE_ENV: 'test',
        HTTP_PORT: String(port),
      })
      expect(code).toBe(1)
      expect(err).toBe(`HTTP_PORT ${String(port)} is already in use`)
      expect(out).toBe('')
    } finally {
      await new Promise(resolve => taken.close(resolve))
    }
  })

  test('returns 1 and names HTTP_PORT for a hex port', async () => {
    const { code, out, err } = await run({
      NODE_ENV: 'test',
      HTTP_PORT: '0x1F90',
    })
    expect(code).toBe(1)
    expect(err).toMatch(/^ {2}HTTP_PORT: /m)
    expect(err).not.toContain('0x1F90')
    expect(out).toBe('')
  })

  test('frees the port when the started line cannot be written', async () => {
    const probe = createServer()
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
    const { port } = probe.address() as AddressInfo
    await new Promise(resolve => probe.close(resolve))
    const destination = new Writable({
      write() {
        throw new Error('log sink down')
      },
    })
    const result = await start({
      env: { ...CONTACT, NODE_ENV: 'test', HTTP_PORT: String(port) },
      mode: 'http',
      root,
      destination,
      stderr: () => undefined,
    })
    expect(result.code).toBe(1)
    const again = createServer()
    await new Promise<void>((resolve, reject) => {
      again.once('error', reject)
      again.listen(port, '127.0.0.1', resolve)
    })
    await new Promise(resolve => again.close(resolve))
  })

  test('close resolves while a request is still in flight', async () => {
    const { destination } = sink()
    const result = await start({
      env: { ...CONTACT, NODE_ENV: 'test', HTTP_PORT: '0' },
      mode: 'http',
      root,
      destination,
    })
    if (result.code !== 0) throw new Error('start failed')
    const url = `http://127.0.0.1:${String(result.port)}`
    const socket = connect(result.port ?? 0, '127.0.0.1')
    await once(socket, 'connect')
    socket.write(
      'POST /tools/ping HTTP/1.1\r\nHost: 127.0.0.1\r\n' +
        'Content-Type: application/json\r\nContent-Length: 10\r\n\r\n{',
    )
    expect((await fetch(`${url}/nope`)).status).toBe(404)
    const outcome = await Promise.race([
      result.close().then(() => 'closed'),
      new Promise(resolve => setTimeout(resolve, 2000, 'still open')),
    ])
    socket.destroy()
    expect(outcome).toBe('closed')
    const after = await fetch(`${url}/tools`).then(
      r => r.status,
      () => 'refused',
    )
    expect(after).toBe('refused')
  })
})

/** The env a chat server needs to start: the database and the login keys. */
function chatEnv(): Record<string, string> {
  return {
    DATABASE_URL: 'postgres://poe2:poe2@127.0.0.1:1/poe2_chat',
    ...loginEnv(),
    OPENROUTER_API_KEY: 'sk-or-test-key-1234567890',
  }
}

function writeDist(): void {
  mkdirSync(join(root, 'apps/web/dist'), { recursive: true })
  writeFileSync(join(root, 'apps/web/dist/index.html'), '<title>chat</title>')
}

async function runChat(
  env: Record<string, string | undefined>,
  { root: chatRoot = root }: { root?: string | undefined } = {},
) {
  const { state, destination, stderr } = sink()
  const result = await start({
    env: {
      NODE_ENV: 'test',
      CHAT_PORT: '0',
      ...CONTACT,
      ...chatEnv(),
      ...env,
    },
    mode: 'chat',
    root: chatRoot,
    destination,
    stderr,
  })
  return { result, state }
}

async function getChat(port: number | undefined, path: string) {
  const response = await fetch(`http://127.0.0.1:${String(port)}${path}`)
  return { status: response.status, text: await response.text() }
}

describe('start in chat mode', () => {
  test('a limit that leaves no call for the final answer stops the start and names the setting', async () => {
    writeDist()
    const { result, state } = await runChat({
      CHAT_TOOL_ROUNDS: '8',
      CHAT_MODEL_CALLS: '8',
    })
    expect(result.code).toBe(1)
    expect(state.errors.join(' ')).toContain('CHAT_MODEL_CALLS')
  })

  test('serves the page and the health route and logs one started line', async () => {
    writeDist()
    const { result, state } = await runChat({})
    if (result.code !== 0) throw new Error(state.errors.join('\n'))
    try {
      expect(await getChat(result.port, '/api/health')).toEqual({
        status: 200,
        text: '{"status":"ok"}',
      })
      expect((await getChat(result.port, '/')).text).toBe('<title>chat</title>')
      const started = state.out
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as { msg: string })
        .filter(line => line.msg === 'started')
      expect(started).toHaveLength(1)
      expect(started[0]).toMatchObject({
        url: `http://127.0.0.1:${String(result.port)}`,
      })
    } finally {
      await result.close()
    }
  })

  test('the start-up recovery runs before the server listens', async () => {
    writeDist()
    const { result, state } = await runChat({})
    if (result.code !== 0) throw new Error(state.errors.join('\n'))
    await result.close()
    const messages = state.out
      .trim()
      .split('\n')
      .map(line => (JSON.parse(line) as { msg: string }).msg)
    const recovery = messages.indexOf(
      'could not mark left-over turns interrupted',
    )
    expect(recovery).toBeGreaterThanOrEqual(0)
    expect(recovery).toBeLessThan(messages.indexOf('started'))
  })

  test('a hosted chat starts without SERVER_TOKEN and listens on every interface', async () => {
    writeDist()
    const { result, state } = await runChat({ HOSTED: 'true' })
    if (result.code !== 0) throw new Error(state.errors.join('\n'))
    await result.close()
    const { url } = state.out
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as { msg: string; url: string })
      .find(line => line.msg === 'started') ?? { url: '' }
    expect(url.startsWith('http://0.0.0.0:')).toBe(true)
  })

  test('a hosted chat without a build returns 1 and names pnpm web:build', async () => {
    const { result, state } = await runChat({ HOSTED: 'true' })
    expect(result.code).toBe(1)
    expect(state.errors.join('\n')).toContain('pnpm web:build')
  })

  test('a local chat without a build warns and serves /api only', async () => {
    const { result, state } = await runChat({})
    if (result.code !== 0) throw new Error(state.errors.join('\n'))
    try {
      expect((await getChat(result.port, '/')).status).toBe(404)
      expect((await getChat(result.port, '/api/health')).status).toBe(200)
      expect(state.out).toContain('"level":40')
    } finally {
      await result.close()
    }
  })

  test('without the repo root, a hosted chat returns 1 and a local one serves /api only', async () => {
    const hosted = await runChat({ HOSTED: 'true' }, { root: undefined })
    expect(hosted.result.code).toBe(1)
    expect(hosted.state.errors.join('\n')).toContain('pnpm web:build')
    const local = await runChat({}, { root: undefined })
    if (local.result.code !== 0) throw new Error('start failed')
    try {
      expect((await getChat(local.result.port, '/api/health')).status).toBe(200)
    } finally {
      await local.result.close()
    }
  })

  test('returns 1 and names CHAT_PORT when the port is taken', async () => {
    writeDist()
    const taken = createServer()
    await new Promise<void>(resolve => taken.listen(0, '127.0.0.1', resolve))
    const { port } = taken.address() as AddressInfo
    try {
      const { result, state } = await runChat({ CHAT_PORT: String(port) })
      expect(result.code).toBe(1)
      expect(state.errors.join('\n')).toBe(
        `CHAT_PORT ${String(port)} is already in use`,
      )
    } finally {
      await new Promise(resolve => taken.close(resolve))
    }
  })

  test('exits 1 and names every missing login key', async () => {
    writeDist()
    const keys = [
      'GOOGLE_CLIENT_ID',
      'GOOGLE_CLIENT_SECRET',
      'AUTH_SECRET',
      'PUBLIC_BASE_URL',
      'FIRST_ADMIN_EMAIL',
    ]
    const { result, state } = await runChat(
      Object.fromEntries(keys.map(key => [key, undefined])),
    )
    expect(result.code).toBe(1)
    const message = state.errors.join('\n')
    for (const key of keys) expect(message).toContain(key)
  })

  test('exits 1 and names OPENROUTER_API_KEY when it is missing, and starts nothing', async () => {
    writeDist()
    const { result, state } = await runChat({ OPENROUTER_API_KEY: undefined })
    expect(result.code).toBe(1)
    expect(state.errors.join('\n')).toContain('OPENROUTER_API_KEY')
    expect(state.out).toBe('')
  })

  test('a hosted chat with an http PUBLIC_BASE_URL exits 1', async () => {
    writeDist()
    const { result, state } = await runChat({
      HOSTED: 'true',
      PUBLIC_BASE_URL: 'http://chat.example',
    })
    expect(result.code).toBe(1)
    expect(state.errors.join('\n')).toContain('PUBLIC_BASE_URL')
  })

  test('answers an unknown /api path with 401 and never the page', async () => {
    writeDist()
    const { result, state } = await runChat({})
    if (result.code !== 0) throw new Error(state.errors.join('\n'))
    try {
      expect((await getChat(result.port, '/api/zzz')).status).toBe(401)
    } finally {
      await result.close()
    }
  })

  test('returns 1 and names DATABASE_URL when it is missing', async () => {
    writeDist()
    const { result, state } = await runChat({ DATABASE_URL: undefined })
    expect(result.code).toBe(1)
    expect(state.errors.join('\n')).toContain('DATABASE_URL')
  })

  test('never reads LOCAL_USER_ID', async () => {
    writeDist()
    const { result, state } = await runChat({
      LOCAL_USER_ID: '0190f3a2-7c1e-7a2b-8f00-123456789abc',
    })
    if (result.code !== 0) throw new Error(state.errors.join('\n'))
    await result.close()
    expect(state.out).not.toContain('LOCAL_USER_ID')
  })

  test('close stops the server', async () => {
    writeDist()
    const { result } = await runChat({})
    if (result.code !== 0) throw new Error('start failed')
    await result.close()
    const after = await getChat(result.port, '/api/health').then(
      r => r.status,
      () => 'refused',
    )
    expect(after).toBe('refused')
  })
})

describe('localUser', () => {
  const ID = '0190f3a2-7c1e-7a2b-8f00-123456789abc'
  const warn = vi.fn()
  const configOf = (env: Record<string, string>) =>
    loadConfig({ ...CONTACT, ...env })

  beforeEach(() => {
    warn.mockClear()
  })

  test('stdio and local http read the id, with the role defaulting to admin', () => {
    for (const mode of ['stdio', 'http'] as const) {
      expect(
        localUser(configOf({ LOCAL_USER_ID: ID }), mode, { warn }),
      ).toEqual({
        id: ID,
        role: 'admin',
      })
    }
    expect(
      localUser(
        configOf({ LOCAL_USER_ID: ID, LOCAL_USER_ROLE: 'member' }),
        'stdio',
        { warn },
      ),
    ).toEqual({ id: ID, role: 'member' })
  })

  test('without the id there is no user, and no warning', () => {
    expect(localUser(configOf({}), 'stdio', { warn })).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
  })

  test('hosted http warns without the id and passes no user', () => {
    const user = localUser(
      configOf({ LOCAL_USER_ID: ID, HOSTED: 'true' }),
      'http',
      { warn },
    )
    expect(user).toBeUndefined()
    expect(warn).toHaveBeenCalledOnce()
    expect(JSON.stringify(warn.mock.calls)).not.toContain(ID)
  })

  test('the chat never reads it', () => {
    expect(
      localUser(configOf({ LOCAL_USER_ID: ID }), 'chat', { warn }),
    ).toBeUndefined()
  })
})
