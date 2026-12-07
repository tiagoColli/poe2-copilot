import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Agent, buildConnector } from 'undici'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { withLogContext } from '../log-context.ts'
import { createLogger } from '../logger.ts'
import { capture, type Capture } from '../test-capture.ts'
import { createHttpClient } from './client.ts'
import type { HttpCacheStore } from './cache-store.ts'
import { HttpAuthError, HttpNetworkError } from './errors.ts'
import { createMemoryHttpCacheStore } from './memory-cache-store.ts'
import { readBody } from './network-error.ts'
import type { SourceSettings } from './sources.ts'
import { manualClock, type ManualClock } from './test-manual-clock.ts'

const sources = {
  local: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }] },
  cached: {
    rules: [{ hits: 100, periodS: 1, restrictS: 0 }],
    cacheTtlMs: 60_000,
  },
  paced: { rules: [{ hits: 1, periodS: 2, restrictS: 0 }] },
} satisfies Record<string, SourceSettings>

type Seen = { url: string | undefined; range: string | undefined }

let server: Server
let base: string
let out: Capture
let seen: Seen[]
let rangeStatus: number
let onRequest: () => void
let answerHeld: (() => void)[]

const HALF = 'x'.repeat(1024)

beforeEach(async () => {
  seen = []
  rangeStatus = 200
  onRequest = () => undefined
  answerHeld = []
  server = createServer((req, res) => {
    seen.push({ url: req.url, range: req.headers.range })
    onRequest()
    if (req.url === '/cut' || req.url === '/stall') {
      res.statusCode = req.headers.range === undefined ? 200 : rangeStatus
      res.setHeader('content-length', String(HALF.length * 2))
      res.write(HALF, () => {
        if (req.url === '/cut') res.destroy()
      })
      return
    }
    if (req.url === '/held') {
      answerHeld.push(() => res.end('late'))
      return
    }
    res.statusCode = req.url === '/denied' ? 401 : 200
    res.end('x'.repeat(256 * 1024))
  })
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  out = capture()
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
})

const noWait = { now: () => Date.now(), sleep: () => Promise.resolve() }

function client(dispatcher?: Agent, store?: HttpCacheStore) {
  return createHttpClient({
    clock: noWait,
    ...(store === undefined ? {} : { cache: { store } }),
    config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30000 },
    logger: createLogger(
      { level: 'info', nodeEnv: 'test', secrets: {} },
      out.stream,
    ),
    sources,
    version: '0.0.0',
    ...(dispatcher === undefined ? {} : { dispatcher }),
  })
}

describe('real sockets', () => {
  test('keeps each request id when a keep-alive socket is reused', async () => {
    const http = client(new Agent({ connections: 1 }))
    for (const id of ['r1', 'r2', 'r3']) {
      const res = await withLogContext({ requestId: id }, () =>
        http.get('local', `${base}/x`),
      )
      await res.body.dump()
    }
    expect(out.lines().map(line => line.requestId)).toEqual(['r1', 'r2', 'r3'])
  })

  test('a 401 body is drained, so the only connection serves the next request', async () => {
    const agent = new Agent({ connections: 1, pipelining: 1 })
    const http = client(agent)
    await expect(http.get('local', `${base}/denied`)).rejects.toBeInstanceOf(
      HttpAuthError,
    )
    const res = await http.get('local', `${base}/x`)
    expect(res.statusCode).toBe(200)
    await res.body.dump()
    await agent.close()
  }, 3000)

  test('close() closes its own agent', async () => {
    const http = client()
    await (await http.get('local', `${base}/x`)).body.dump()
    await http.close()
    await expect(http.get('local', `${base}/x`)).rejects.toMatchObject({
      code: 'UND_ERR_DESTROYED',
    })
  })

  test('close() leaves an injected dispatcher open', async () => {
    const agent = new Agent()
    const http = client(agent)
    await http.close()
    const res = await http.get('local', `${base}/x`)
    expect(res.statusCode).toBe(200)
    await res.body.dump()
    await agent.close()
  })

  test.each(['cached', 'local'] as const)(
    'a body cut mid-stream is an HttpNetworkError through getCached (%s)',
    async source => {
      const store = createMemoryHttpCacheStore()
      const http = client(undefined, store)
      const error: unknown = await http
        .getCached(source, `${base}/cut`)
        .catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(HttpNetworkError)
      expect(error).toMatchObject({
        networkCode: 'UND_ERR_REQ_RETRY',
        source,
        url: `${base}/cut`,
      })
      expect(store.size()).toBe(0)
      expect(seen.length).toBeGreaterThan(1)
      expect(seen[1]?.range).toMatch(/^bytes=/)
      await http.close()
    },
  )

  test('a cut body whose Range retry is answered 503 is still an HttpNetworkError', async () => {
    rangeStatus = 503
    const http = client()
    const error: unknown = await http
      .getCached('local', `${base}/cut`)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(HttpNetworkError)
    expect(seen[1]?.range).toMatch(/^bytes=/)
    await http.close()
  })

  test('a POST body cut mid-stream is an HttpNetworkError through readBody', async () => {
    const http = client()
    const url = `${base}/cut`
    const response = await http.request('local', url, {
      method: 'POST',
      body: '{}',
    })
    await expect(
      readBody(response, { source: 'local', url }),
    ).rejects.toBeInstanceOf(HttpNetworkError)
    expect(seen).toHaveLength(1)
    await http.close()
  })

  test('an abort during the body read is not a network error', async () => {
    const http = client()
    const controller = new AbortController()
    const pending = http.getCached('local', `${base}/stall`, {
      signal: controller.signal,
    })
    await expect.poll(() => seen.length).toBe(1)
    setTimeout(() => {
      controller.abort()
    }, 50)
    const error: unknown = await pending.catch((caught: unknown) => caught)
    expect(error).toMatchObject({ name: 'AbortError' })
    expect(error).not.toBeInstanceOf(HttpNetworkError)
    await http.close()
  })
})

describe('send-time spacing', () => {
  type Callback = Parameters<ReturnType<typeof buildConnector>>[1]

  let clock: ManualClock
  let agent: Agent
  let arrivals: number[]
  let connects: number
  let holding: boolean
  let held: { connect: () => void; callback: Callback }[]

  beforeEach(() => {
    clock = manualClock()
    arrivals = []
    connects = 0
    holding = true
    held = []
    onRequest = () => {
      arrivals.push(clock.now())
    }
    const connect = buildConnector({})
    agent = new Agent({
      connect: (options, callback) => {
        connects += 1
        const run = () => {
          connect(options, callback)
        }
        if (holding) held.push({ connect: run, callback })
        else run()
      },
    })
  })

  afterEach(async () => {
    await agent.destroy()
  })

  function paced() {
    return createHttpClient({
      clock,
      config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30000 },
      logger: createLogger(
        { level: 'info', nodeEnv: 'test', secrets: {} },
        out.stream,
      ),
      sources,
      version: '0.0.0',
      dispatcher: agent,
    })
  }

  function releaseConnects() {
    holding = false
    for (const { connect } of held.splice(0)) connect()
  }

  function refuseConnects() {
    holding = false
    for (const { callback } of held.splice(0)) {
      const error = new Error('connect ECONNREFUSED 127.0.0.1')
      callback(Object.assign(error, { code: 'ECONNREFUSED' }), null)
    }
  }

  function state() {
    return { connects, arrivals: [...arrivals], sleepers: clock.sleepers() }
  }

  async function drained(pending: ReturnType<ReturnType<typeof paced>['get']>) {
    await (await pending).body.dump()
  }

  test('three calls on a cold connection reach the server one period apart', async () => {
    const http = paced()
    const calls = [1, 2, 3].map(() => drained(http.get('paced', `${base}/x`)))
    await expect
      .poll(state)
      .toEqual({ connects: 1, arrivals: [], sleepers: [2000, 4000] })

    clock.advanceTo(2000)
    await expect
      .poll(state)
      .toEqual({ connects: 1, arrivals: [], sleepers: [4000, 6000] })
    clock.advanceTo(4000)
    await expect
      .poll(state)
      .toEqual({ connects: 1, arrivals: [], sleepers: [6000, 8000] })

    releaseConnects()
    await expect.poll(() => arrivals).toEqual([4000])
    clock.advanceTo(6000)
    await expect.poll(() => arrivals).toEqual([4000, 6000])
    clock.advanceTo(8000)
    await expect.poll(() => arrivals).toEqual([4000, 6000, 8000])
    await Promise.all(calls)
  })

  test('a call made right after a slow first connection waits one period from the send', async () => {
    const http = paced()
    const first = drained(http.get('paced', `${base}/x`))
    await expect.poll(() => connects).toBe(1)
    clock.advanceTo(3900)
    releaseConnects()
    await first
    expect(arrivals).toEqual([3900])

    const second = drained(http.get('paced', `${base}/x`))
    await expect
      .poll(() => ({ arrivals: [...arrivals], sleepers: clock.sleepers() }))
      .toEqual({ arrivals: [3900], sleepers: [5900] })
    clock.advanceTo(5900)
    await second
    expect(arrivals).toEqual([3900, 5900])
  })

  test('a request counts from when it was written, not from when it was answered', async () => {
    holding = false
    const http = paced()
    const first = drained(http.get('paced', `${base}/held`))
    await expect.poll(() => arrivals).toEqual([0])

    clock.advanceTo(1500)
    const second = drained(http.get('paced', `${base}/x`))
    await expect.poll(() => clock.sleepers()).toEqual([2000])
    for (const answer of answerHeld.splice(0)) answer()
    await first
    clock.advanceTo(2000)
    await second
    expect(arrivals).toEqual([0, 2000])
  })

  test('a connection that fails does not block the callers behind it', async () => {
    const http = paced()
    const post: Promise<unknown> = http
      .request('paced', `${base}/x`, { method: 'POST', body: '{}' })
      .catch((caught: unknown) => caught)
    const get = drained(http.get('paced', `${base}/x`))
    await expect
      .poll(state)
      .toEqual({ connects: 1, arrivals: [], sleepers: [2000] })

    clock.advanceTo(1000)
    refuseConnects()
    const error = await post
    expect(error).toBeInstanceOf(HttpNetworkError)
    expect(error).toMatchObject({ networkCode: 'ECONNREFUSED' })

    clock.advanceTo(2000)
    await expect
      .poll(state)
      .toEqual({ connects: 1, arrivals: [], sleepers: [3000] })
    clock.advanceTo(3000)
    await get
    expect(arrivals).toEqual([3000])
  })

  test('an aborted call does not block the callers behind it', async () => {
    const http = paced()
    const controller = new AbortController()
    const first: Promise<unknown> = http
      .get('paced', `${base}/x`, { signal: controller.signal })
      .catch((caught: unknown) => caught)
    const second = drained(http.get('paced', `${base}/x`))
    await expect
      .poll(state)
      .toEqual({ connects: 1, arrivals: [], sleepers: [2000] })

    clock.advanceTo(1000)
    controller.abort()
    expect(await first).toMatchObject({ name: 'AbortError' })
    releaseConnects()

    clock.advanceTo(2000)
    await expect
      .poll(() => ({ arrivals: [...arrivals], sleepers: clock.sleepers() }))
      .toEqual({ arrivals: [], sleepers: [3000] })
    clock.advanceTo(3000)
    await second
    expect(arrivals).toEqual([3000])
  })

  test('a call aborted while it waits for its slot rejects at once and frees the slot', async () => {
    const http = paced()
    const first = drained(http.get('paced', `${base}/x`))
    const controller = new AbortController()
    const second: Promise<unknown> = http
      .get('paced', `${base}/x`, { signal: controller.signal })
      .catch((caught: unknown) => caught)
    await expect
      .poll(state)
      .toEqual({ connects: 1, arrivals: [], sleepers: [2000] })

    clock.advanceTo(1000)
    controller.abort()
    expect(await second).toMatchObject({ name: 'AbortError' })

    const third = drained(http.get('paced', `${base}/x`))
    await expect.poll(() => clock.sleepers()).toEqual([2000, 3000])
    releaseConnects()
    await first
    clock.advanceTo(3000)
    await third
    expect(arrivals).toEqual([1000, 3000])
  })
})
