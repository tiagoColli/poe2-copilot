import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { request, SnapshotAgent, type Dispatcher } from 'undici'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createLogger } from '../logger.ts'
import { capture } from '../test-capture.ts'
import { createHttpClient } from './client.ts'
import type { Clock } from './context.ts'
import { HttpNetworkError } from './errors.ts'
import {
  createPlaybackAgent,
  createSnapshotRecorder,
  readSnapshotEntries,
  recordingProblem,
  SNAPSHOT_REQUEST_HEADERS,
  SNAPSHOT_RESPONSE_HEADERS,
  snapshotFileProblems,
  trimForStorage,
  type SnapshotEntry,
  type SnapshotRecorder,
  type SnapshotResponse,
} from './snapshots.ts'
import type { SourceSettings } from './sources.ts'
import { createMemoryHttpCacheStore } from './memory-cache-store.ts'

const BODY = Buffer.from('[{"id":"a"}]').toString('base64')

function response(overrides: Partial<SnapshotResponse> = {}): SnapshotResponse {
  return {
    statusCode: 200,
    headers: { 'content-type': 'application/json' },
    body: BODY,
    trailers: {},
    ...overrides,
  }
}

function entry(
  responses: SnapshotResponse[] = [response()],
  request: Partial<SnapshotEntry['request']> = {},
): SnapshotEntry {
  return {
    request: {
      method: 'GET',
      url: 'https://s.test/a',
      headers: {},
      ...request,
    },
    responses,
  }
}

function file(...entries: SnapshotEntry[]) {
  return entries.map((snapshot, index) => ({
    hash: `h${String(index)}`,
    snapshot: { ...snapshot, callCount: 0, timestamp: '2026-01-01T00:00:00Z' },
  }))
}

const statuses = (...codes: number[]) =>
  codes.map(statusCode => response({ statusCode }))

describe('recordingProblem', () => {
  test('one request with one plain 200 may be saved', () => {
    expect(recordingProblem([entry()])).toBeUndefined()
  })

  test.each([
    ['no entry', [], 'recorded no request'],
    [
      'a 503 before the 200',
      [entry(statuses(503, 200))],
      'recorded 2 responses (503, 200)',
    ],
    [
      'a 429 and a 503 before the 200',
      [entry(statuses(429, 503, 200))],
      'recorded 3 responses (429, 503, 200)',
    ],
    ['a 404', [entry(statuses(404))], 'status 404'],
    ['a 301', [entry(statuses(301))], 'status 301'],
    ['a 304', [entry(statuses(304))], 'status 304'],
    ['two requests', [entry(), entry()], 'recorded 2 requests'],
    [
      'a gzipped 200',
      [entry([response({ headers: { 'content-encoding': 'gzip' } })])],
      'the response is compressed (content-encoding: gzip)',
    ],
    [
      'an identity content-encoding',
      [entry([response({ headers: { 'Content-Encoding': 'identity' } })])],
      'the response is compressed (content-encoding: identity)',
    ],
  ])('%s is refused', (_name, entries, reason) => {
    expect(recordingProblem(entries)).toBe(reason)
  })
})

describe('recordingProblem: body size', () => {
  test('a body of 6 MB may not be saved', () => {
    const body = Buffer.alloc(6 * 1024 * 1024, 'a').toString('base64')
    expect(recordingProblem([entry([response({ body })])])).toBe(
      'the response body is larger than 5 MB',
    )
  })

  test('a body of exactly 5 MB may be saved', () => {
    const body = Buffer.alloc(5 * 1024 * 1024, 'a').toString('base64')
    expect(recordingProblem([entry([response({ body })])])).toBeUndefined()
  })
})

describe('trimForStorage', () => {
  const allowed = {
    'content-type': 'application/json',
    etag: '"v1"',
    'last-modified': 'Mon, 01 Jan 2026 00:00:00 GMT',
    'cache-control': 'max-age=300',
    age: '30',
  }

  function trimmed(headers: SnapshotResponse['headers']) {
    return trimForStorage(entry([response({ headers })])).responses[0]?.headers
  }

  test('only the allow-listed response headers remain', () => {
    expect(
      trimmed({
        ...allowed,
        'set-cookie': 'sid=1',
        'cf-ray': 'r',
        'report-to': '{}',
        date: 'Mon, 01 Jan 2026 00:00:00 GMT',
        connection: 'keep-alive',
        'keep-alive': 'timeout=5',
        'transfer-encoding': 'chunked',
        'x-custom': '1',
      }),
    ).toEqual(allowed)
  })

  test('a set-cookie list is removed', () => {
    expect(trimmed({ etag: '"v1"', 'set-cookie': ['a=1', 'b=2'] })).toEqual({
      etag: '"v1"',
    })
  })

  test('trailers are emptied', () => {
    const [stored] = trimForStorage(
      entry([response({ trailers: { 'x-t': '1' } })]),
    ).responses
    expect(stored?.trailers).toEqual({})
  })

  test('header names match in any casing', () => {
    expect(trimmed({ ETag: '"v1"', 'Set-Cookie': 'a=1' })).toEqual({
      ETag: '"v1"',
    })
  })

  test('no allowed header leaves no header', () => {
    expect(trimmed({ 'x-custom': '1', date: 'now' })).toEqual({})
  })

  test('the body, status and request stay, and the input is not changed', () => {
    const input = entry([response({ headers: { 'cf-ray': 'r' } })])
    const output = trimForStorage(input)
    expect(output.request).toEqual(input.request)
    expect(output.responses[0]).toMatchObject({ statusCode: 200, body: BODY })
    expect(input.responses[0]?.headers).toEqual({ 'cf-ray': 'r' })
  })
})

describe('snapshotFileProblems', () => {
  test('a valid one-entry file has no problem', () => {
    expect(snapshotFileProblems(file(entry()))).toEqual([])
  })

  test('a POST with a request body is allowed', () => {
    expect(
      snapshotFileProblems(
        file(entry(undefined, { method: 'POST', body: '{"q":1}' })),
      ),
    ).toEqual([])
  })

  test.each([[{ body: '' }], [{}]])(
    'a GET with an empty or missing request body is allowed (%j)',
    request => {
      expect(snapshotFileProblems(file(entry(undefined, request)))).toEqual([])
    },
  )

  test('an accept request header is allowed', () => {
    expect(
      snapshotFileProblems(
        file(entry(undefined, { headers: { accept: 'application/json' } })),
      ),
    ).toEqual([])
  })

  test('a body that uses + and / is base64', () => {
    const body = Buffer.from([0xfb, 0xff, 0xbf]).toString('base64')
    expect(body).toBe('+/+/')
    expect(snapshotFileProblems(file(entry([response({ body })])))).toEqual([])
  })

  test('a body of exactly 5 MB passes', () => {
    const body = Buffer.alloc(5 * 1024 * 1024, 'a').toString('base64')
    expect(snapshotFileProblems(file(entry([response({ body })])))).toEqual([])
  })

  test('a body of 6 MB is checked without a crash and reported as too large', () => {
    const body = Buffer.alloc(6 * 1024 * 1024, 'a').toString('base64')
    expect(snapshotFileProblems(file(entry([response({ body })])))).toEqual([
      'body is larger than 5 MB',
    ])
    expect(
      snapshotFileProblems(file(entry([response({ body: `${body}!` })]))),
    ).toEqual(['body is not base64', 'body is larger than 5 MB'])
  })

  test.each([
    [
      'an object',
      {},
      'not a snapshot list: Invalid input: expected array, received object',
    ],
    [
      'null',
      null,
      'not a snapshot list: Invalid input: expected array, received null',
    ],
    [
      'an entry without responses',
      [{ hash: 'h', snapshot: { request: entry().request } }],
      'not a snapshot list: 0.snapshot.responses: Invalid input: expected array, received undefined',
    ],
  ])('%s is not a snapshot list', (_name, parsed, problem) => {
    expect(snapshotFileProblems(parsed)).toEqual([problem])
  })

  test.each([
    ['an empty list', file(), ['no entry']],
    ['two entries', file(entry(), entry()), ['expected 1 entry, found 2']],
    [
      'a user-agent request header',
      file(entry(undefined, { headers: { 'user-agent': 'x' } })),
      ['request header not allowed: user-agent'],
    ],
    [
      'set-cookie and cf-ray response headers',
      file(
        entry([response({ headers: { 'set-cookie': 'a', 'cf-ray': 'r' } })]),
      ),
      [
        'response header not allowed: set-cookie',
        'response header not allowed: cf-ray',
      ],
    ],
    [
      'two responses',
      file(entry([response(), response()])),
      ['expected 1 response, found 2'],
    ],
    ['a 503', file(entry(statuses(503))), ['status 503']],
    [
      'a body that is not base64',
      file(entry([response({ body: 'not base64!' })])),
      ['body is not base64'],
    ],
    [
      'a trailer',
      file(entry([response({ trailers: { 'x-t': '1' } })])),
      ['trailer not allowed: x-t'],
    ],
    [
      'a response-only header on the request',
      file(entry(undefined, { headers: { etag: '"v"' } })),
      ['request header not allowed: etag'],
    ],
    [
      'a request-only header on the response',
      file(entry([response({ headers: { accept: 'text/html' } })])),
      ['response header not allowed: accept'],
    ],
    [
      'a GET with a request body',
      file(entry(undefined, { body: '{"q":1}' })),
      ['GET request with a body'],
    ],
    [
      'a POST without a body key',
      file(entry(undefined, { method: 'POST' })),
      ['POST request without a body'],
    ],
    [
      'a POST with an empty body',
      file(entry(undefined, { method: 'POST', body: '' })),
      ['POST request without a body'],
    ],
    ...['PUT', 'DELETE', 'HEAD', 'post'].map(
      method =>
        [
          `a ${method}`,
          file(entry(undefined, { method, body: '{"q":1}' })),
          [`method ${method}`],
        ] as [string, unknown, string[]],
    ),
    [
      'a POST with a content-type request header',
      file(
        entry(undefined, {
          method: 'POST',
          body: '{"q":1}',
          headers: { 'content-type': 'application/json' },
        }),
      ),
      ['request header not allowed: content-type'],
    ],
    [
      'a request body that is not a string',
      [
        {
          hash: 'h',
          snapshot: {
            ...entry(),
            request: { ...entry().request, method: 'POST', body: { q: 1 } },
          },
        },
      ],
      [
        'not a snapshot list: 0.snapshot.request.body: Invalid input: expected string, received object',
      ],
    ],
    [
      'three faults in one POST file',
      file(
        entry([response({ headers: { 'cf-ray': 'r' } }), response()], {
          method: 'POST',
        }),
      ),
      [
        'POST request without a body',
        'expected 1 response, found 2',
        'response header not allowed: cf-ray',
      ],
    ],
    [
      'credentials in the request URL',
      file(entry(undefined, { url: 'https://user:tok-u-1@s.test/a' })),
      ['request URL holds credentials'],
    ],
    [
      'a request URL that does not parse',
      file(entry(undefined, { url: '/a' })),
      ['request URL is not valid'],
    ],
    [
      'a user name in the request URL',
      file(entry(undefined, { url: 'https://tok-u-2@s.test/a' })),
      ['request URL holds credentials'],
    ],
    [
      'a password alone in the request URL',
      file(entry(undefined, { url: 'https://:tok-u-3@s.test/a' })),
      ['request URL holds credentials'],
    ],
    [
      'a plain http request URL',
      file(entry(undefined, { url: 'http://s.test/a' })),
      ['request URL is not https'],
    ],
    [
      'a file request URL',
      file(entry(undefined, { url: 'file:///etc/hosts' })),
      ['request URL is not https'],
    ],
    [
      'base64 with a character outside the alphabet',
      file(entry([response({ body: 'QUJ!' })])),
      ['body is not base64'],
    ],
    [
      'base64 with a wrong length',
      file(entry([response({ body: 'QUJD=' })])),
      ['body is not base64'],
    ],
    [
      'hand-edited header casing',
      file(entry([response({ headers: { ETag: '"v"', 'Set-Cookie': 'a' } })])),
      ['response header not allowed: Set-Cookie'],
    ],
    [
      'a content-encoding response header',
      file(entry([response({ headers: { 'content-encoding': 'gzip' } })])),
      ['response header not allowed: content-encoding'],
    ],
    [
      'three faults in one file',
      file(
        entry([response({ headers: { 'cf-ray': 'r' } }), response()], {
          headers: { 'user-agent': 'x' },
        }),
      ),
      [
        'request header not allowed: user-agent',
        'expected 1 response, found 2',
        'response header not allowed: cf-ray',
      ],
    ],
  ])('%s is reported', (_name, parsed, problems) => {
    expect(snapshotFileProblems(parsed)).toEqual(problems)
  })
})

const TTL = 300_000
const sources = {
  local: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }], cacheTtlMs: TTL },
} satisfies Record<string, SourceSettings>

const LEAGUES = '[{"id":"a","name":"A"}]'

type Seen = { url: string; headers: IncomingHttpHeaders }

let server: Server
let base: string
let seen: Seen[]
let dir: string
let now: number
let sleeps: number[]
let recorder: SnapshotRecorder
let opened: Dispatcher[]

const clock: Clock = {
  now: () => now,
  sleep: ms => {
    sleeps.push(ms)
    now += ms
    return Promise.resolve()
  },
}

beforeEach(async () => {
  seen = []
  sleeps = []
  opened = []
  now = 1_000_000
  const hits = new Map<string, number>()
  server = createServer((req, res) => {
    const url = req.url ?? ''
    seen.push({ url, headers: req.headers })
    const hit = (hits.get(url) ?? 0) + 1
    hits.set(url, hit)
    if (url === '/search' || url === '/search-down') {
      let sent = ''
      req.setEncoding('utf8')
      req.on('data', (chunk: string) => {
        sent += chunk
      })
      req.on('end', () => {
        res.statusCode = url === '/search' ? 200 : 503
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ sent }))
      })
    } else if (url === '/flaky' && hit === 1) {
      res.statusCode = 503
      res.end('down')
    } else if (url === '/missing') {
      res.statusCode = 404
      res.end('[]')
    } else if (url === '/missing-after-503') {
      res.statusCode = hit === 1 ? 503 : 404
      res.end(hit === 1 ? 'down' : '[]')
    } else if (url === '/echo') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ agent: req.headers['user-agent'] }))
    } else if (url === '/echo-escaped') {
      res.end(
        JSON.stringify({ agent: req.headers['user-agent'] }).replaceAll(
          '/',
          '\\/',
        ),
      )
    } else if (url === '/echo-encoded') {
      res.end(encodeURIComponent(req.headers['user-agent'] ?? ''))
    } else if (url === '/echo-upper') {
      res.end((req.headers['user-agent'] ?? '').toUpperCase())
    } else if (url === '/echo-etag') {
      res.setHeader('etag', `"${req.headers['user-agent'] ?? ''}"`)
      res.end(LEAGUES)
    } else if (url === '/echo-dropped') {
      res.setHeader('x-agent', req.headers['user-agent'] ?? '')
      res.end(LEAGUES)
    } else if (url === '/big') {
      res.setHeader('content-type', 'application/json')
      res.end(`["${'a'.repeat(6 * 1024 * 1024)}"]`)
    } else if (url === '/gzip') {
      res.setHeader('content-encoding', 'gzip')
      res.end(gzipSync(LEAGUES))
    } else {
      res.setHeader('content-type', 'application/json')
      res.setHeader('etag', '"v1"')
      res.setHeader('age', '30')
      res.setHeader('set-cookie', ['sid=tok-c-9', 'other=1'])
      res.setHeader('cf-ray', 'tok-ray-1-GRU')
      res.setHeader('report-to', '{"group":"cf-nel"}')
      res.end(LEAGUES)
    }
  })
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  dir = await mkdtemp(join(tmpdir(), 'poe2-snapshots-'))
  recorder = createSnapshotRecorder()
})

afterEach(async () => {
  await recorder.close()
  for (const dispatcher of opened) await dispatcher.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  await rm(dir, { recursive: true, force: true })
})

function client(
  dispatcher: Dispatcher,
  {
    cached = true,
    contact = 'dev@example.com',
    version = '1.0.0',
  }: { cached?: boolean; contact?: string; version?: string } = {},
) {
  return createHttpClient({
    config: { HTTP_CONTACT: contact, HTTP_MAX_WAIT_MS: 30000 },
    logger: createLogger(
      { level: 'silent', nodeEnv: 'test', secrets: {} },
      capture().stream,
    ),
    sources,
    dispatcher,
    clock,
    version,
    ...(cached ? { cache: { store: createMemoryHttpCacheStore() } } : {}),
  })
}

async function playback(path: string): Promise<Dispatcher> {
  const agent = await createPlaybackAgent(path)
  opened.push(agent)
  return agent
}

async function record(path: string, name: string): Promise<string> {
  const target = join(dir, name)
  await client(recorder.dispatcher).getCached('local', `${base}${path}`)
  expect(await recorder.save(target)).toEqual({ saved: true })
  return target
}

type StoredFile = { snapshot: SnapshotEntry }[]

async function stored(path: string): Promise<StoredFile> {
  return JSON.parse(await readFile(path, 'utf8')) as StoredFile
}

describe('record and replay through the client', () => {
  test('a recording made through the client replays through the client with no request', async () => {
    const target = await record('/a', 'a.json')
    const replayed = await client(await playback(target)).getCached(
      'local',
      `${base}/a`,
    )
    expect(replayed.body.toString()).toBe(LEAGUES)
    expect(replayed.statusCode).toBe(200)
    expect(replayed.cache).toBe('miss')
    expect(seen).toHaveLength(1)
  })

  test('a recording keeps no request header and only allow-listed response headers', async () => {
    const target = join(dir, 'a.json')
    await client(recorder.dispatcher, {
      contact: 'leak-check@example.com',
    }).getCached('local', `${base}/a`, {
      headers: { authorization: 'Bearer tok-h-1' },
    })
    expect(seen[0]?.headers).toMatchObject({
      authorization: 'Bearer tok-h-1',
      'user-agent': expect.stringContaining('leak-check@example.com') as string,
    })
    expect(await recorder.save(target)).toEqual({ saved: true })

    const text = await readFile(target, 'utf8')
    for (const secret of ['tok-h-1', 'leak-check', 'tok-c-9', 'tok-ray-1']) {
      expect(text).not.toContain(secret)
    }
    const [saved] = await stored(target)
    expect(saved?.snapshot.request.headers).toEqual({})
    expect(saved?.snapshot.responses).toHaveLength(1)
    expect(saved?.snapshot.responses[0]?.headers).toEqual({
      'content-type': 'application/json',
      etag: '"v1"',
      age: '30',
    })
    expect(saved?.snapshot.responses[0]?.trailers).toEqual({})
    expect(snapshotFileProblems(await stored(target))).toEqual([])
  })

  test('a replay keeps the recorded Age, so fetchedAt is 30 s before the call', async () => {
    const target = await record('/a', 'a.json')
    now += 5000
    const replayed = await client(await playback(target)).getCached(
      'local',
      `${base}/a`,
    )
    expect(replayed.fetchedAt).toEqual(new Date(now - 30_000))
  })

  test('an unrecorded request fails with No snapshot found and no retry', async () => {
    const target = await record('/a', 'a.json')
    const http = client(await playback(target))
    const failed = http.getCached('local', `${base}/nope`)
    await expect(failed).rejects.toThrow(/No snapshot found for GET \/nope/)
    await expect(failed).rejects.not.toBeInstanceOf(HttpNetworkError)
    expect(seen.map(request => request.url)).toEqual(['/a'])
    expect(sleeps).toEqual([])
  })

  test('a replay matches after a version and contact change', async () => {
    const target = await record('/a', 'a.json')
    const http = client(await playback(target), {
      version: '9.9.9',
      contact: 'https://other.example',
    })
    const replayed = await http.getCached('local', `${base}/a`)
    expect(replayed.body.toString()).toBe(LEAGUES)
  })

  test('three replays leave the file unchanged', async () => {
    const target = await record('/a', 'a.json')
    const before = await readFile(target)
    const agent = await createPlaybackAgent(target)
    const http = client(agent, { cached: false })
    for (let call = 0; call < 3; call += 1) {
      const replayed = await http.getCached('local', `${base}/a`)
      expect(replayed).toMatchObject({ statusCode: 200, cache: 'bypass' })
      expect(replayed.body.toString()).toBe(LEAGUES)
    }
    await agent.close()
    expect((await readFile(target)).equals(before)).toBe(true)
    expect(seen).toHaveLength(1)
  })

  test('a call after the TTL replays the 200 as a miss', async () => {
    const target = await record('/a', 'a.json')
    const http = client(await playback(target))
    expect((await http.getCached('local', `${base}/a`)).cache).toBe('miss')
    expect((await http.getCached('local', `${base}/a`)).cache).toBe('hit')
    now += TTL + 1
    const late = await http.getCached('local', `${base}/a`)
    expect(late).toMatchObject({ statusCode: 200, cache: 'miss' })
    expect(late.body.toString()).toBe(LEAGUES)
  })

  test('a missing fixture rejects with an error naming the file', async () => {
    const target = join(dir, 'missing.json')
    await expect(createPlaybackAgent(target)).rejects.toThrow(
      `snapshot file ${target} cannot be read (ENOENT)`,
    )
    expect(seen).toHaveLength(0)
  })

  test('an unparsable fixture rejects without quoting its content', async () => {
    const target = join(dir, 'conflict.json')
    await writeFile(target, 'tok-c1 <<<<<<< HEAD\n[{"hash":"x"}]\n')
    const error = await createPlaybackAgent(target).catch(
      (thrown: unknown) => thrown,
    )
    expect(error).toBeInstanceOf(Error)
    const { message, cause } = error as Error
    expect(message).toBe(`snapshot file ${target} is not valid JSON`)
    expect(cause).toBeUndefined()
    expect(
      JSON.stringify([message, (error as Error).stack, cause]),
    ).not.toContain('tok-')
  }, 2000)

  test('the playback agent is closed when its file fails to load', async () => {
    const target = join(dir, 'ok.json')
    await writeFile(target, JSON.stringify(file(entry())))
    const load = vi
      .spyOn(SnapshotAgent.prototype, 'loadSnapshots')
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('load failed'))
    const close = vi.spyOn(SnapshotAgent.prototype, 'close')
    try {
      await expect(createPlaybackAgent(target)).rejects.toThrow('load failed')
      expect(close).toHaveBeenCalledTimes(1)
    } finally {
      load.mockRestore()
      close.mockRestore()
    }
  })

  test('a fixture that breaks the rules rejects and lists each problem', async () => {
    const target = join(dir, 'two.json')
    await writeFile(
      target,
      JSON.stringify(
        file(entry([response({ headers: { 'cf-ray': 'r' } }), response()])),
      ),
    )
    await expect(createPlaybackAgent(target)).rejects.toThrow(
      `snapshot file ${target} breaks the fixture rules: expected 1 response, found 2; response header not allowed: cf-ray`,
    )
  })
})

describe('POST record and replay through the client', () => {
  const JSON_HEADERS = { 'content-type': 'application/json' }

  async function post(dispatcher: Dispatcher, body: string, path = '/search') {
    const response = await client(dispatcher, { cached: false }).request(
      'local',
      `${base}${path}`,
      { method: 'POST', headers: JSON_HEADERS, body },
    )
    return { status: response.statusCode, text: await response.body.text() }
  }

  async function recordPost(name: string): Promise<string> {
    const target = join(dir, name)
    await post(recorder.dispatcher, '{"q":1}')
    expect(await recorder.save(target)).toEqual({ saved: true })
    return target
  }

  test('a recorded POST replays through the client with no request', async () => {
    const target = join(dir, 'search.json')
    await client(recorder.dispatcher, {
      cached: false,
      contact: 'leak-check@example.com',
    }).request('local', `${base}/search`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: '{"q":1}',
    })
    expect(await recorder.save(target)).toEqual({ saved: true })

    const saved = await stored(target)
    expect(saved).toHaveLength(1)
    expect(saved[0]?.snapshot.request).toMatchObject({
      method: 'POST',
      url: `${base}/search`,
      body: '{"q":1}',
      headers: {},
    })
    expect(await readFile(target, 'utf8')).not.toContain('leak-check')
    expect(snapshotFileProblems(saved)).toEqual([])

    const replayed = await post(await playback(target), '{"q":1}')
    expect(replayed).toEqual({ status: 200, text: '{"sent":"{\\"q\\":1}"}' })
    expect(seen).toHaveLength(1)
  })

  test.each([
    ['another body', '{"q":2}'],
    ['the same JSON in other bytes', '{ "q": 1 }'],
  ])('%s finds no snapshot', async (_name, body) => {
    const agent = await playback(await recordPost('search.json'))
    const failed = post(agent, body)
    await expect(failed).rejects.toThrow(/No snapshot found for POST/)
    await expect(failed).rejects.not.toBeInstanceOf(HttpNetworkError)
    expect(seen).toHaveLength(1)
  })

  test('a POST answered 503 is sent once, saves nothing and keeps the old file', async () => {
    const target = join(dir, 'old.json')
    await writeFile(target, 'old file\n')
    await expect(
      post(recorder.dispatcher, '{"q":1}', '/search-down'),
    ).rejects.toMatchObject({ name: 'HttpStatusError', status: 503 })
    expect(await recorder.save(target)).toEqual({
      saved: false,
      reason: 'status 503',
    })
    expect(await readFile(target, 'utf8')).toBe('old file\n')
    expect(seen).toHaveLength(1)
    expect(sleeps).toEqual([])
  })
})

describe('what the recorder refuses to save', () => {
  const OLD = 'old file\n'

  test.each([
    ['a 503 before the 200', ['/flaky'], 'recorded 2 responses (503, 200)'],
    ['a 404', ['/missing'], 'status 404'],
    ['no request', [], 'recorded no request'],
    ['two URLs before one save', ['/a', '/b'], 'recorded 2 requests'],
    [
      'an unasked gzip',
      ['/gzip'],
      'the response is compressed (content-encoding: gzip)',
    ],
  ])(
    '%s saves nothing, keeps the old file and clears the recorder',
    async (_name, paths, reason) => {
      const target = join(dir, 'old.json')
      await writeFile(target, OLD)
      const http = client(recorder.dispatcher, { cached: false })
      for (const path of paths) await http.getCached('local', `${base}${path}`)

      expect(await recorder.save(target)).toEqual({ saved: false, reason })
      expect(await readFile(target, 'utf8')).toBe(OLD)

      const next = join(dir, 'next.json')
      await http.getCached('local', `${base}/next`)
      expect(await recorder.save(next)).toEqual({ saved: true })
      const saved = await stored(next)
      expect(saved).toHaveLength(1)
      expect(saved[0]?.snapshot.request.url).toBe(`${base}/next`)
    },
  )

  const LEAK = 'https://leak.example/Check'

  test.each([
    ['in the body', '/echo', 'body'],
    ['JSON-escaped in the body', '/echo-escaped', 'body'],
    ['percent-encoded in the body', '/echo-encoded', 'body'],
    ['in another letter case in the body', '/echo-upper', 'body'],
    ['in the URL', `/a?contact=${LEAK}`, 'URL'],
    [
      'percent-encoded in the URL',
      `/a?contact=${encodeURIComponent(LEAK)}`,
      'URL',
    ],
    ['in a kept response header', '/echo-etag', 'response header'],
  ])(
    'a forbidden value %s saves nothing and keeps the old file',
    async (_name, path, where) => {
      await recorder.close()
      recorder = createSnapshotRecorder({ forbidden: ['', LEAK] })
      const target = join(dir, 'old.json')
      await writeFile(target, OLD)
      const http = client(recorder.dispatcher, {
        cached: false,
        contact: LEAK,
      })
      await http.getCached('local', `${base}${path}`)
      expect(await recorder.save(target)).toEqual({
        saved: false,
        reason: `the recorded ${where} holds a value that must not be stored`,
      })
      expect(await readFile(target, 'utf8')).toBe(OLD)
    },
  )

  test('a forbidden value in a response header that is not kept is saved without it', async () => {
    await recorder.close()
    recorder = createSnapshotRecorder({ forbidden: [LEAK] })
    const target = join(dir, 'dropped.json')
    const http = client(recorder.dispatcher, { cached: false, contact: LEAK })
    await http.getCached('local', `${base}/echo-dropped`)
    expect(await recorder.save(target)).toEqual({ saved: true })
    expect((await readFile(target, 'utf8')).toLowerCase()).not.toContain(
      'leak.example',
    )
  })

  test.each([
    ['as it is', JSON.stringify({ contact: LEAK })],
    ['JSON-escaped', `{"contact":"${LEAK.replaceAll('/', '\\/')}"}`],
    ['percent-encoded', JSON.stringify({ q: encodeURIComponent(LEAK) })],
    ['in another letter case', JSON.stringify({ contact: LEAK.toUpperCase() })],
  ])(
    'a forbidden value %s in a POST request body saves nothing and keeps the old file',
    async (_name, body) => {
      await recorder.close()
      recorder = createSnapshotRecorder({ forbidden: ['', LEAK] })
      const target = join(dir, 'old.json')
      await writeFile(target, OLD)
      const response = await client(recorder.dispatcher, {
        cached: false,
      }).request('local', `${base}/search`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      })
      await response.body.dump()
      expect(await recorder.save(target)).toEqual({
        saved: false,
        reason:
          'the recorded request body holds a value that must not be stored',
      })
      expect(await readFile(target, 'utf8')).toBe(OLD)
    },
  )

  test('a POST without a body recorded below the client is not saved', async () => {
    const target = join(dir, 'old.json')
    await writeFile(target, OLD)
    const { body } = await request(`${base}/a`, {
      method: 'POST',
      dispatcher: recorder.dispatcher,
    })
    await body.dump()
    expect(await recorder.save(target)).toEqual({
      saved: false,
      reason: 'POST request without a body',
    })
    expect(await readFile(target, 'utf8')).toBe(OLD)
  })

  test('a saved recording is cleared, so the next file holds only its own request', async () => {
    await record('/a', 'a.json')
    const second = await stored(await record('/b', 'b.json'))
    expect(second.map(each => each.snapshot.request.url)).toEqual([`${base}/b`])
  })
})

describe('the allow-lists', () => {
  test('the request list is never empty, which would match every header', () => {
    expect(SNAPSHOT_REQUEST_HEADERS).toEqual(['accept'])
  })

  test('the response list is the five cache and content headers', () => {
    expect(SNAPSHOT_RESPONSE_HEADERS).toEqual([
      'content-type',
      'etag',
      'last-modified',
      'cache-control',
      'age',
    ])
  })
})

describe('saving with transformBody', () => {
  async function fetchThrough(dispatcher: Dispatcher, path: string) {
    await client(dispatcher).getCached('local', `${base}${path}`)
  }

  test('a transformBody that shrinks a 6 MB body is saved', async () => {
    const target = join(dir, 'big.json')
    await fetchThrough(recorder.dispatcher, '/big')
    expect(
      await recorder.save(target, {
        transformBody: () => Buffer.from('["small"]'),
      }),
    ).toEqual({ saved: true })
    const [saved] = await stored(target)
    expect(
      Buffer.from(
        saved?.snapshot.responses[0]?.body ?? '',
        'base64',
      ).toString(),
    ).toBe('["small"]')
  })

  test('the same 6 MB body without transformBody is refused', async () => {
    await fetchThrough(recorder.dispatcher, '/big')
    expect(await recorder.save(join(dir, 'big.json'))).toEqual({
      saved: false,
      reason: 'the response body is larger than 5 MB',
    })
  })

  test('a transformBody that returns 6 MB is refused', async () => {
    await fetchThrough(recorder.dispatcher, '/leagues')
    expect(
      await recorder.save(join(dir, 'grown.json'), {
        transformBody: () => Buffer.alloc(6 * 1024 * 1024, 'a'),
      }),
    ).toEqual({ saved: false, reason: 'the response body is larger than 5 MB' })
  })

  test('a transformBody that writes the contact into the body is refused', async () => {
    const guarded = createSnapshotRecorder({ forbidden: ['dev@example.com'] })
    try {
      await fetchThrough(guarded.dispatcher, '/leagues')
      expect(
        await guarded.save(join(dir, 'leak.json'), {
          transformBody: () => Buffer.from('["dev@example.com"]'),
        }),
      ).toEqual({
        saved: false,
        reason: 'the recorded body holds a value that must not be stored',
      })
    } finally {
      await guarded.close()
    }
  })

  test('a transformBody that throws saves nothing and forgets the recording', async () => {
    const target = join(dir, 'thrown.json')
    await fetchThrough(recorder.dispatcher, '/leagues')
    await expect(
      recorder.save(target, {
        transformBody: () => {
          throw new Error('seed FourRing1 is missing')
        },
      }),
    ).rejects.toThrow('seed FourRing1 is missing')
    await expect(readFile(target)).rejects.toThrow()
    expect(await recorder.save(target)).toEqual({
      saved: false,
      reason: 'recorded no request',
    })
  })

  test('transformBody is not called for a 404', async () => {
    const transformBody = vi.fn(() => Buffer.from('[]'))
    await fetchThrough(recorder.dispatcher, '/missing')
    expect(
      await recorder.save(join(dir, 'missing.json'), { transformBody }),
    ).toEqual({ saved: false, reason: 'status 404' })
    expect(transformBody).not.toHaveBeenCalled()
  })
})

describe('a declared 404', () => {
  async function fetchMissing(dispatcher: Dispatcher, path = '/missing') {
    await client(dispatcher, { cached: false }).getCached(
      'local',
      `${base}${path}`,
    )
  }

  test('a 404 saved with status 404 is stored as one 404 response', async () => {
    const target = join(dir, 'missing.json')
    await fetchMissing(recorder.dispatcher)
    expect(await recorder.save(target, { status: 404 })).toEqual({
      saved: true,
    })
    const [saved] = await stored(target)
    expect(saved?.snapshot.responses.map(each => each.statusCode)).toEqual([
      404,
    ])
  })

  test('a 404 saved without a status is refused as before', async () => {
    await fetchMissing(recorder.dispatcher)
    expect(await recorder.save(join(dir, 'missing.json'))).toEqual({
      saved: false,
      reason: 'status 404',
    })
  })

  test('a 200 saved with status 404 is refused', async () => {
    await fetchMissing(recorder.dispatcher, '/leagues')
    expect(
      await recorder.save(join(dir, 'leagues.json'), { status: 404 }),
    ).toEqual({ saved: false, reason: 'status 200' })
  })

  test('a 503 retried into a 404 is refused, naming both responses', async () => {
    const http = client(recorder.dispatcher, { cached: false })
    await http.getCached('local', `${base}/missing-after-503`)
    expect(
      await recorder.save(join(dir, 'missing.json'), { status: 404 }),
    ).toEqual({ saved: false, reason: 'recorded 2 responses (503, 404)' })
  })

  test('a file with one 404 response breaks no fixture rule', () => {
    expect(snapshotFileProblems(file(entry(statuses(404))))).toEqual([])
  })

  test.each([500, 304, 301])(
    'a file with one %i response still breaks the status rule',
    status => {
      expect(snapshotFileProblems(file(entry(statuses(status))))).toEqual([
        `status ${String(status)}`,
      ])
    },
  )

  test('a recorded 404 replays with its status and body', async () => {
    const target = join(dir, 'missing.json')
    await fetchMissing(recorder.dispatcher)
    expect(await recorder.save(target, { status: 404 })).toEqual({
      saved: true,
    })
    const replayed = await client(await playback(target), {
      cached: false,
    }).getCached('local', `${base}/missing`)
    expect(replayed.statusCode).toBe(404)
    expect(replayed.body.toString()).toBe('[]')
    expect(seen.map(each => each.url)).toEqual(['/missing'])
  })
})

describe('playback of several files', () => {
  test('entries read from two files replay both requests', async () => {
    const first = await record('/leagues', 'first.json')
    const second = await record('/other', 'second.json')
    const agent = await createPlaybackAgent(
      await readSnapshotEntries([first, second]),
    )
    opened.push(agent)
    const http = client(agent, { cached: false })
    expect(
      (await http.getCached('local', `${base}/leagues`)).body.toString(),
    ).toBe(LEAGUES)
    expect(
      (await http.getCached('local', `${base}/other`)).body.toString(),
    ).toBe(LEAGUES)
    expect(seen.map(each => each.url)).toEqual(['/leagues', '/other'])
  })

  test('the same request in two files is refused, naming both', async () => {
    const first = await record('/leagues', 'first.json')
    const copy = join(dir, 'copy.json')
    await writeFile(copy, await readFile(first))
    await expect(readSnapshotEntries([first, copy])).rejects.toThrow(
      `the request GET ${base}/leagues is in two snapshot files: ${first}, ${copy}`,
    )
  })

  test('a file that breaks the fixture rules is refused, naming it', async () => {
    const good = await record('/leagues', 'good.json')
    const bad = join(dir, 'bad.json')
    await writeFile(bad, JSON.stringify(file(entry(statuses(500)))))
    await expect(readSnapshotEntries([good, bad])).rejects.toThrow(
      `snapshot file ${bad} breaks the fixture rules: status 500`,
    )
  })

  test('an entry without a hash breaks the fixture rules', () => {
    expect(snapshotFileProblems([{ snapshot: entry() }])).toEqual([
      'not a snapshot list: 0.hash: Invalid input: expected string, received undefined',
    ])
  })

  test('no entries is refused', async () => {
    await expect(createPlaybackAgent([])).rejects.toThrow(
      'no snapshot entry to replay',
    )
  })
})
