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
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { start } from './start.ts'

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
