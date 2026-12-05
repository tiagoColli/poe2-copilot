import {
  createLogger,
  createMemoryHttpCacheStore,
  type HttpCacheEntry,
  type HttpCacheKey,
  type HttpCacheStore,
} from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createFallbackCacheStore } from './fallback-store.ts'

const KEY: HttpCacheKey = { source: 's', method: 'GET', url: 'https://h.test/' }
const NOW = new Date(123_000)

function entry(body: string): HttpCacheEntry {
  return {
    status: 200,
    headers: {},
    body: Buffer.from(body),
    etag: null,
    lastModified: null,
    fetchedAt: new Date(0),
    staleAt: new Date(1000),
    deleteAt: new Date(1000),
  }
}

type Behaviour = () => Promise<HttpCacheEntry | undefined>

type FakeStore = HttpCacheStore & {
  calls: {
    op: 'get' | 'put'
    key: HttpCacheKey
    now?: Date
    entry?: HttpCacheEntry
  }[]
  next: Behaviour[]
}

function fakeStore(always: Behaviour): FakeStore {
  const store: FakeStore = {
    calls: [],
    next: [],
    get(key, now) {
      store.calls.push({ op: 'get', key, now })
      return (store.next.shift() ?? always)()
    },
    async put(key, stored) {
      store.calls.push({ op: 'put', key, entry: stored })
      await (store.next.shift() ?? always)()
    },
  }
  return store
}

const works =
  (body: string): Behaviour =>
  () =>
    Promise.resolve(entry(body))
const empty: Behaviour = () => Promise.resolve(undefined)
const fails =
  (fields: Record<string, unknown> = { code: 'ECONNREFUSED' }): Behaviour =>
  () =>
    Promise.reject(
      Object.assign(new Error('postgres://u:tok-db-3@h/db refused'), fields),
    )
const never: Behaviour = () => new Promise(() => undefined)
const after =
  (ms: number, settle: Behaviour): Behaviour =>
  () =>
    new Promise((resolve, reject) => {
      setTimeout(() => {
        settle().then(resolve, reject)
      }, ms)
    })

let out: Capture
let rejections: unknown[]
const onRejection = (reason: unknown) => rejections.push(reason)

beforeEach(() => {
  out = capture()
  rejections = []
  process.on('unhandledRejection', onRejection)
})

afterEach(() => {
  process.off('unhandledRejection', onRejection)
  vi.useRealTimers()
})

function build(primary: FakeStore, fallback: FakeStore, timeoutMs = 20) {
  return createFallbackCacheStore({
    primary,
    fallback,
    timeoutMs,
    logger: createLogger(
      { level: 'info', nodeEnv: 'test', secrets: {} },
      out.stream,
    ),
  })
}

const messages = () => out.lines().map(line => line.msg)
const warnings = () =>
  out.lines().filter(line => line.msg === 'http cache fallback')

describe('fallback cache store', () => {
  test('an entry from the primary is returned and the fallback is not read', async () => {
    const primary = fakeStore(works('p'))
    const fallback = fakeStore(works('f'))
    const got = await build(primary, fallback).get(KEY, NOW)
    expect(got?.body.toString()).toBe('p')
    expect(fallback.calls).toEqual([])
    expect(out.lines()).toEqual([])
  })

  test('nothing from the primary is nothing, and the fallback is not read', async () => {
    const primary = fakeStore(empty)
    const fallback = fakeStore(works('f'))
    expect(await build(primary, fallback).get(KEY, NOW)).toBeUndefined()
    expect(fallback.calls).toEqual([])
  })

  test('a get the primary rejects is answered by the fallback, with one warning', async () => {
    const fallback = fakeStore(works('f'))
    const got = await build(fakeStore(fails()), fallback).get(KEY, NOW)
    expect(got?.body.toString()).toBe('f')
    expect(warnings()).toEqual([
      expect.objectContaining({
        level: 40,
        op: 'get',
        errorName: 'Error',
        errorCode: 'ECONNREFUSED',
      }),
    ])
  })

  test('an answered call leaves no timer behind', async () => {
    vi.useFakeTimers()
    await build(fakeStore(works('p')), fakeStore(works('f'))).get(KEY, NOW)
    expect(vi.getTimerCount()).toBe(0)
  })

  test('a get passes the same key and time to the primary and to the fallback', async () => {
    const primary = fakeStore(fails())
    const fallback = fakeStore(works('f'))
    await build(primary, fallback).get(KEY, NOW)
    const call = { op: 'get', key: KEY, now: NOW }
    expect(primary.calls).toEqual([call])
    expect(fallback.calls).toEqual([call])
  })

  test('the memory store as fallback answers by the time of the call', async () => {
    const memory = createMemoryHttpCacheStore()
    const store = createFallbackCacheStore({
      primary: fakeStore(fails()),
      fallback: memory,
      timeoutMs: 20,
      logger: createLogger(
        { level: 'info', nodeEnv: 'test', secrets: {} },
        out.stream,
      ),
    })
    await store.put(KEY, entry('m'))
    expect((await store.get(KEY, new Date(999)))?.body.toString()).toBe('m')
    expect(await store.get(KEY, new Date(1000))).toBeUndefined()
    expect(memory.size()).toBe(0)
  })

  test('a rejection that is not an Error falls back and is logged by its type', async () => {
    const primary = fakeStore(() =>
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      Promise.reject('refused tok-db-9'),
    )
    const got = await build(primary, fakeStore(works('f'))).get(KEY, NOW)
    expect(got?.body.toString()).toBe('f')
    expect(warnings()).toEqual([
      expect.objectContaining({ errorName: 'string', errorCode: null }),
    ])
    expect(out.text()).not.toContain('tok-db-9')
  })

  test('a put the primary rejects goes to the fallback with the same key and entry', async () => {
    const fallback = fakeStore(empty)
    const stored = entry('x')
    await build(fakeStore(fails()), fallback).put(KEY, stored)
    expect(fallback.calls).toEqual([{ op: 'put', key: KEY, entry: stored }])
    expect(warnings()).toEqual([expect.objectContaining({ op: 'put' })])
  })

  test('three failed calls log one warning', async () => {
    const primary = fakeStore(fails())
    const store = build(primary, fakeStore(empty))
    await store.get(KEY, NOW)
    await store.put(KEY, entry('x'))
    await store.get(KEY, NOW)
    expect(primary.calls.map(call => call.op)).toEqual(['get', 'put', 'get'])
    expect(warnings()).toHaveLength(1)
    expect(messages()).toEqual(['http cache fallback'])
  })

  test('fail, work, fail answers from fallback, primary, fallback and logs warn, recovered, warn', async () => {
    const primary = fakeStore(works('p'))
    primary.next = [fails(), works('p'), fails()]
    const store = build(primary, fakeStore(works('f')))
    const bodies = []
    for (let call = 0; call < 3; call += 1) {
      bodies.push((await store.get(KEY, NOW))?.body.toString())
    }
    expect(bodies).toEqual(['f', 'p', 'f'])
    expect(messages()).toEqual([
      'http cache fallback',
      'http cache store recovered',
      'http cache fallback',
    ])
    expect(out.lines()[1]).toMatchObject({ level: 30, op: 'get' })
  })

  test('a store that never answers is replaced within the timeout', async () => {
    const startedAt = Date.now()
    const got = await build(fakeStore(never), fakeStore(works('f'))).get(
      KEY,
      NOW,
    )
    expect(got?.body.toString()).toBe('f')
    expect(Date.now() - startedAt).toBeLessThan(200)
    expect(warnings()).toEqual([
      expect.objectContaining({ errorName: 'TimeoutError', errorCode: null }),
    ])
  })

  test('the default timeout is 500 ms', async () => {
    vi.useFakeTimers()
    const store = createFallbackCacheStore({
      primary: fakeStore(never),
      fallback: fakeStore(works('f')),
      logger: createLogger(
        { level: 'info', nodeEnv: 'test', secrets: {} },
        out.stream,
      ),
    })
    let settled = false
    const pending = store.get(KEY, NOW).then(got => {
      settled = true
      return got
    })
    await vi.advanceTimersByTimeAsync(499)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect((await pending)?.body.toString()).toBe('f')
  })

  test('the message of a store error is never logged', async () => {
    const store = build(fakeStore(fails()), fakeStore(empty))
    await store.get(KEY, NOW)
    await store.put(KEY, entry('x'))
    expect(warnings()).toHaveLength(1)
    expect(out.text()).not.toContain('tok-db-3')
    expect(out.text()).not.toContain('postgres://')
  })

  test('a primary that throws synchronously falls back like a rejection', async () => {
    const primary = fakeStore(() => {
      throw Object.assign(new TypeError('sync'), { code: 'ECONNREFUSED' })
    })
    const got = await build(primary, fakeStore(works('f'))).get(KEY, NOW)
    expect(got?.body.toString()).toBe('f')
    expect(warnings()).toEqual([
      expect.objectContaining({
        errorName: 'TypeError',
        errorCode: 'ECONNREFUSED',
      }),
    ])
  })

  test('when both stores reject, the caller gets the fallback rejection', async () => {
    const fallback = fakeStore(() => Promise.reject(new Error('fallback down')))
    await expect(
      build(fakeStore(fails()), fallback).get(KEY, NOW),
    ).rejects.toThrow('fallback down')
  })

  test('a missing table falls back like a refused connection', async () => {
    const wrapped = (): Promise<never> =>
      Promise.reject(
        new Error('Failed query', {
          cause: Object.assign(new Error('relation does not exist'), {
            code: '42P01',
          }),
        }),
      )
    const got = await build(fakeStore(wrapped), fakeStore(works('f'))).get(
      KEY,
      NOW,
    )
    expect(got?.body.toString()).toBe('f')
    expect(warnings()).toEqual([
      expect.objectContaining({ op: 'get', errorCode: '42P01' }),
    ])
  })

  test('a rejection that arrives after the timeout is ignored', async () => {
    const store = build(fakeStore(after(70, fails())), fakeStore(works('f')))
    expect((await store.get(KEY, NOW))?.body.toString()).toBe('f')
    await new Promise(resolve => setTimeout(resolve, 120))
    expect(rejections).toEqual([])
    expect(warnings()).toHaveLength(1)
    expect(messages()).toEqual(['http cache fallback'])
  })

  test('an entry that arrives after the timeout is dropped and is not a recovery', async () => {
    const store = build(
      fakeStore(after(70, works('late'))),
      fakeStore(works('f')),
    )
    expect((await store.get(KEY, NOW))?.body.toString()).toBe('f')
    await new Promise(resolve => setTimeout(resolve, 120))
    expect(messages()).toEqual(['http cache fallback'])
    expect((await store.get(KEY, NOW))?.body.toString()).toBe('f')
    await new Promise(resolve => setTimeout(resolve, 120))
    expect(messages()).toEqual(['http cache fallback'])
    expect(rejections).toEqual([])
  })
})
