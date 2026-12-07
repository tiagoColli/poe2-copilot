import { randomUUID } from 'node:crypto'
import { createLogger, createRedactor, type Logger } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import type { RunStore } from '@poe2/db'
import {
  createMemoryRunStore,
  type MemoryRunStore,
} from '@poe2/db/run-store-testing'
import { beforeEach, describe, expect, test } from 'vitest'
import {
  closeStatus,
  createRunLog,
  disabledRunLog,
  type RunLog,
} from './run-log.ts'

let out: Capture
let logger: Logger
let store: MemoryRunStore

beforeEach(() => {
  out = capture()
  logger = createLogger(
    { level: 'debug', nodeEnv: 'test', secrets: {} },
    out.stream,
  )
  store = createMemoryRunStore()
})

const SUCCEEDED = { threw: false, error: undefined, aborted: false }

async function openRun(
  options: {
    store?: RunStore
    redactor?: ReturnType<ReturnType<typeof createRedactor>['forRun']>
    signal?: AbortSignal
    jobId?: string
    attempt?: number
  } = {},
) {
  const attempt = options.attempt ?? 1
  const runId = await store.open({
    jobId: options.jobId ?? randomUUID(),
    job: 'probe',
    source: null,
    dataset: null,
    trigger: 'cron',
    startedBy: null,
    params: {},
    attempt,
    startedAt: new Date(),
    expiresAt: new Date(Date.now() + 900_000),
  })
  const signal = options.signal ?? new AbortController().signal
  const handle = createRunLog({
    store: options.store ?? store,
    redactor: options.redactor ?? createRedactor({}).forRun(),
    logger,
    signal,
    runId,
    attempt,
  })
  return { runId, handle, signal }
}

async function stored(runId: string) {
  const found = await store.get(runId)
  if (found === undefined) throw new Error(`run ${runId} not stored`)
  return found
}

const children = (parentId: string) =>
  store.runs().filter(run => run.parentRunId === parentId)

describe('closeStatus', () => {
  test.each([
    { threw: false, aborted: false, status: 'succeeded' },
    { threw: true, aborted: false, status: 'failed' },
    { threw: false, aborted: true, status: 'expired' },
    { threw: true, aborted: true, status: 'expired' },
  ])(
    'threw $threw, aborted $aborted → $status',
    ({ threw, aborted, status }) => {
      expect(closeStatus({ threw, aborted })).toBe(status)
    },
  )

  test('a signal aborted after the handler settled does not make the run expired', async () => {
    const controller = new AbortController()
    const { runId, handle } = await openRun({ signal: controller.signal })
    const settled = { ...SUCCEEDED, aborted: controller.signal.aborted }
    controller.abort(new Error('resolved'))
    await handle.close(settled, controller.signal)
    expect((await stored(runId)).run).toMatchObject({
      status: 'succeeded',
      error: null,
    })
  })

  test('an expired run stores the abort reason, redacted', async () => {
    const controller = new AbortController()
    const { runId, handle } = await openRun({ signal: controller.signal })
    controller.abort(new Error('job expired at https://h.test/?key=s3cret'))
    await handle.close({ ...SUCCEEDED, aborted: true }, controller.signal)
    expect((await stored(runId)).run).toMatchObject({
      status: 'expired',
      error: {
        name: 'Expired',
        message: 'job expired at https://h.test/?key=[REDACTED]',
      },
    })
  })
})

describe('RunLog', () => {
  test('event, count, addCost, setLabel and setRawHash reach the store', async () => {
    const { runId, handle } = await openRun()
    await handle.log.event('info', 'fetch', 'got 3 rows', { page: 1 })
    handle.log.count({ fetched: 2 })
    handle.log.count({ fetched: 3, skipped: 1 })
    await handle.log.addCost({ inputTokens: 10 })
    await handle.log.addCost({ inputTokens: 5, usd: 0.25 })
    handle.log.setLabel('0.2.9')
    handle.log.setLabel('0.3.1')
    handle.log.setRawHash('a'.repeat(64))
    expect(await handle.close(SUCCEEDED, new AbortController().signal)).toBe(
      true,
    )
    const { run, events } = await stored(runId)
    expect(run).toMatchObject({
      status: 'succeeded',
      fetched: 5,
      skipped: 1,
      upserted: 0,
      deleted: 0,
      sourceVersion: '0.3.1',
      rawHash: 'a'.repeat(64),
      cost: { inputTokens: 15, usd: 0.25 },
      error: null,
    })
    expect(run.finishedAt).toBeInstanceOf(Date)
    expect(events).toEqual([
      expect.objectContaining({
        level: 'info',
        step: 'fetch',
        message: 'got 3 rows',
        data: { page: 1 },
      }),
    ])
  })

  test.each([{ fetched: -1 }, { fetched: 1.5 }, { skipped: Number.NaN }])(
    'count(%j) throws a TypeError',
    async counts => {
      const { handle } = await openRun()
      expect(() => {
        handle.log.count(counts)
      }).toThrow(TypeError)
    },
  )

  test('count with an unknown key throws a TypeError', async () => {
    const { handle } = await openRun()
    expect(() => {
      handle.log.count({ rows: 1 } as never)
    }).toThrow(TypeError)
  })

  test.each([{ usd: Infinity }, { usd: -1 }, { usd: Number.NaN }])(
    'addCost(%j) throws a TypeError',
    async cost => {
      const { handle } = await openRun()
      expect(() => handle.log.addCost(cost)).toThrow(TypeError)
    },
  )

  test('a failed handler closes the run failed with the redacted error', async () => {
    const secret = 'secret-value-123'
    const redactor = createRedactor({ API_KEY: secret }).forRun()
    const { runId, handle } = await openRun({ redactor })
    const error = Object.assign(new Error(`login with ${secret} failed`), {
      code: 'E_AUTH',
    })
    await handle.close(
      { threw: true, error, aborted: false },
      new AbortController().signal,
    )
    expect((await stored(runId)).run).toMatchObject({
      status: 'failed',
      error: {
        name: 'Error',
        code: 'E_AUTH',
        message: 'login with [REDACTED] failed',
      },
    })
  })

  test('a failed run stores the cause messages and the first code of a wrapped query error', async () => {
    const secret = 'pw-query-8812'
    const redactor = createRedactor({ DB_PASSWORD: secret }).forRun()
    const { runId, handle } = await openRun({ redactor })
    const error = new Error(`Failed query: select $1::int\nparams: ${secret}`, {
      cause: Object.assign(
        new Error(`invalid input syntax for type integer: "${secret}"`),
        { name: 'error', code: '22P02' },
      ),
    })
    await handle.close(
      { threw: true, error, aborted: false },
      new AbortController().signal,
    )
    expect((await stored(runId)).run.error).toEqual({
      name: 'Error',
      code: '22P02',
      message:
        'Failed query: select $1::int\nparams: [REDACTED]: invalid input syntax for type integer: "[REDACTED]"',
    })
  })

  test('event redacts its step, message and data', async () => {
    const secret = 'secret-value-123'
    const redactor = createRedactor({ API_KEY: secret }).forRun()
    const { runId, handle } = await openRun({ redactor })
    await handle.log.event('warn', `step ${secret}`, `msg ${secret}`, {
      token: 'abc',
      url: 'https://h.test/?q=1',
    })
    const [event] = (await stored(runId)).events
    expect(event).toMatchObject({
      step: 'step [REDACTED]',
      message: 'msg [REDACTED]',
      data: { token: '[REDACTED]', url: 'https://h.test/?q=[REDACTED]' },
    })
  })

  test('events fired without waiting are written in call order before flush resolves', async () => {
    const { runId, handle } = await openRun()
    void handle.log.event('info', 's', 'one')
    void handle.log.event('info', 's', 'two')
    void handle.log.event('info', 's', 'three')
    await handle.flush()
    expect((await stored(runId)).events.map(e => e.message)).toEqual([
      'one',
      'two',
      'three',
    ])
  })

  test('a failed event write is logged and its promise resolves', async () => {
    const failing: RunStore = {
      ...store,
      event: () => Promise.reject(new Error('db down')),
    }
    const { handle } = await openRun({ store: failing })
    await expect(handle.log.event('info', 's', 'm')).resolves.toBeUndefined()
    expect(out.lines()).toContainEqual(
      expect.objectContaining({
        level: 50,
        msg: 'run event write failed',
        errorName: 'Error',
      }),
    )
    expect(out.text()).not.toContain('db down')
  })

  test('a failed cost write is logged and its promise resolves', async () => {
    const failing: RunStore = {
      ...store,
      addCost: () => Promise.reject(new Error('db down')),
    }
    const { handle } = await openRun({ store: failing })
    await expect(handle.log.addCost({ usd: 1 })).resolves.toBeUndefined()
    expect(out.lines()).toContainEqual(
      expect.objectContaining({ msg: 'run cost write failed' }),
    )
  })

  test('setRawHash keeps the last value', async () => {
    const { runId, handle } = await openRun()
    handle.log.setRawHash('a'.repeat(64))
    handle.log.setRawHash('b'.repeat(64))
    await handle.close(SUCCEEDED, new AbortController().signal)
    expect((await stored(runId)).run.rawHash).toBe('b'.repeat(64))
  })

  test('setLabel and setRawHash are stored redacted', async () => {
    const secret = 'secret-value-123'
    const redactor = createRedactor({ API_KEY: secret }).forRun()
    const { runId, handle } = await openRun({ redactor })
    handle.log.setLabel(`v1 ${secret}`)
    handle.log.setRawHash(`h ${secret}`)
    await handle.close(SUCCEEDED, new AbortController().signal)
    expect((await stored(runId)).run).toMatchObject({
      sourceVersion: 'v1 [REDACTED]',
      rawHash: 'h [REDACTED]',
    })
  })

  test('a slow first write still lands before a fast second one', async () => {
    const slowFirst: RunStore = {
      ...store,
      event: async (runId, input) => {
        if (input.message === 'one') {
          await new Promise(resolve => setImmediate(resolve))
        }
        return store.event(runId, input)
      },
    }
    const { runId, handle } = await openRun({ store: slowFirst })
    void handle.log.event('info', 's', 'one')
    void handle.log.event('info', 's', 'two')
    await handle.flush()
    expect((await stored(runId)).events.map(e => e.message)).toEqual([
      'one',
      'two',
    ])
  })

  test('cost keys are stored redacted', async () => {
    const secret = 'secret-value-123'
    const redactor = createRedactor({ API_KEY: secret }).forRun()
    const { runId, handle } = await openRun({ redactor })
    await handle.log.addCost({ [`k-${secret}`]: 1 })
    expect((await stored(runId)).run.cost).toEqual({ 'k-[REDACTED]': 1 })
  })

  test('a cost key over 64 characters, or more than 64 keys in one run, throws a TypeError', async () => {
    const { handle } = await openRun()
    expect(() => handle.log.addCost({ ['k'.repeat(65)]: 1 })).toThrow(TypeError)
    const many = Object.fromEntries(
      Array.from({ length: 64 }, (_, i) => [`k${String(i)}`, 1]),
    )
    await handle.log.addCost(many)
    expect(() => handle.log.addCost({ one_more: 1 })).toThrow(TypeError)
    await expect(handle.log.addCost({ k0: 2 })).resolves.toBeUndefined()
  })

  test('a count that would pass the int4 limit throws a TypeError and leaves the counts as they were', async () => {
    const { runId, handle } = await openRun()
    expect(() => {
      handle.log.count({ fetched: 2 ** 31 })
    }).toThrow(TypeError)
    handle.log.count({ fetched: 2 ** 31 - 1 })
    expect(() => {
      handle.log.count({ skipped: 1, fetched: 1 })
    }).toThrow(TypeError)
    await handle.close(SUCCEEDED, new AbortController().signal)
    expect((await stored(runId)).run).toMatchObject({
      fetched: 2 ** 31 - 1,
      skipped: 0,
    })
  })
})

describe('RunLog.dataset', () => {
  test('dataset opens a child run with its own counts and adds them to the parent', async () => {
    const { runId, handle } = await openRun()
    handle.log.count({ fetched: 1 })
    const result = await handle.log.dataset('mods', async child => {
      child.count({ fetched: 2 })
      await child.event('info', 'mods', 'done')
      await child.addCost({ usd: 0.5 })
      return 'mods-ok'
    })
    await handle.log.dataset('bases', child => {
      child.count({ fetched: 3 })
    })
    await handle.close(SUCCEEDED, new AbortController().signal)
    expect(result).toBe('mods-ok')
    const parent = (await stored(runId)).run
    expect(parent).toMatchObject({
      fetched: 6,
      status: 'succeeded',
      cost: { usd: 0.5 },
    })
    const kids = children(runId)
    expect(kids.map(k => [k.dataset, k.status, k.fetched])).toEqual([
      ['mods', 'succeeded', 2],
      ['bases', 'succeeded', 3],
    ])
    const mods = kids.find(k => k.dataset === 'mods')
    expect(mods?.cost).toEqual({ usd: 0.5 })
    expect((await stored(mods?.id ?? '')).events).toEqual([
      expect.objectContaining({ message: 'done' }),
    ])
  })

  test('a dataset whose fn throws closes the child failed and rethrows to the handler', async () => {
    const { runId, handle } = await openRun()
    const boom = new Error('mods broke')
    await expect(
      handle.log.dataset('mods', () => {
        throw boom
      }),
    ).rejects.toBe(boom)
    await handle.close(SUCCEEDED, new AbortController().signal)
    expect(children(runId)).toEqual([
      expect.objectContaining({
        dataset: 'mods',
        status: 'failed',
        error: { name: 'Error', message: 'mods broke' },
      }),
    ])
    expect((await stored(runId)).run.status).toBe('succeeded')
  })

  test('dataset inside a dataset throws', async () => {
    const { handle } = await openRun()
    await expect(
      handle.log.dataset('a', child => (child as RunLog).dataset('b', () => 1)),
    ).rejects.toThrow('dataset "b" cannot run inside another dataset')
  })

  test('the same dataset twice in one attempt throws', async () => {
    const { handle } = await openRun()
    await handle.log.dataset('a', () => 1)
    await expect(handle.log.dataset('a', () => 2)).rejects.toThrow(
      'dataset "a" already ran in this attempt',
    )
  })

  test('a dataset whose signal was aborted as it settled closes expired', async () => {
    const controller = new AbortController()
    const { runId, handle } = await openRun({ signal: controller.signal })
    await handle.log.dataset('mods', () => {
      controller.abort(new Error('expired'))
    })
    expect(children(runId)[0]?.status).toBe('expired')
  })

  test('text protected in a child is scrubbed from the parent error', async () => {
    const transcript = 'the quick brown fox jumps over the lazy dog again'
    const { runId, handle } = await openRun()
    await handle.log.dataset('captions', child => {
      child.protect(transcript)
    })
    await handle.close(
      {
        threw: true,
        error: new Error(`parse failed near ${transcript}`),
        aborted: false,
      },
      new AbortController().signal,
    )
    const { run } = await stored(runId)
    expect(JSON.stringify(run)).not.toContain(transcript)
    expect(run.error).toEqual({
      name: 'Error',
      message: 'parse failed near [REDACTED]',
    })
  })

  test('text protected by one run is not scrubbed from another run of the same redactor', async () => {
    const transcript = 'the quick brown fox jumps over the lazy dog again'
    const redactor = createRedactor({})
    const a = await openRun({ redactor: redactor.forRun() })
    const b = await openRun({ redactor: redactor.forRun() })
    a.handle.log.protect(transcript)
    await b.handle.log.event('info', 's', transcript)
    expect((await stored(b.runId)).events[0]?.message).toBe(transcript)
  })

  test('a retry resumes the same child run as the next attempt', async () => {
    const jobId = randomUUID()
    const first = await openRun({ jobId })
    await expect(
      first.handle.log.dataset('mods', child => {
        child.count({ upserted: 1 })
        throw new Error('first try')
      }),
    ).rejects.toThrow('first try')
    await first.handle.close(
      { threw: true, error: new Error('first try'), aborted: false },
      new AbortController().signal,
    )
    const second = await openRun({ jobId, attempt: 2 })
    expect(second.runId).toBe(first.runId)
    await second.handle.log.dataset('mods', child => {
      child.count({ upserted: 5 })
    })
    await second.handle.close(SUCCEEDED, new AbortController().signal)
    expect(children(first.runId)).toEqual([
      expect.objectContaining({
        dataset: 'mods',
        attempt: 2,
        status: 'succeeded',
        upserted: 5,
        error: null,
      }),
    ])
  })

  test('a child writes its pending events before it closes', async () => {
    const calls: string[] = []
    const watching: RunStore = {
      ...store,
      event: async (runId, input) => {
        await new Promise(resolve => setImmediate(resolve))
        calls.push(`event ${input.message}`)
        return store.event(runId, input)
      },
      close: async (runId, close) => {
        calls.push(`close ${runId}`)
        return store.close(runId, close)
      },
    }
    const { runId, handle } = await openRun({ store: watching })
    await handle.log.dataset('mods', child => {
      void child.event('info', 'mods', 'late')
    })
    const childId = children(runId)[0]?.id ?? ''
    expect(calls).toEqual(['event late', `close ${childId}`])
  })

  test('a child run the store cannot close is logged and the dataset still returns', async () => {
    const { runId } = await openRun()
    const childCloseFails: RunStore = {
      ...store,
      close: (id, close) =>
        id === runId
          ? store.close(id, close)
          : Promise.reject(new Error('db down')),
    }
    const scoped = createRunLog({
      store: childCloseFails,
      redactor: createRedactor({}).forRun(),
      logger,
      signal: new AbortController().signal,
      runId,
      attempt: 1,
    })
    await expect(scoped.log.dataset('mods', () => 'ok')).resolves.toBe('ok')
    expect(out.lines()).toContainEqual(
      expect.objectContaining({
        msg: 'run log close failed',
        errorName: 'Error',
      }),
    )
  })

  test('a child the store cannot open rejects without calling fn, and the name can be tried again', async () => {
    let refused = 0
    const flaky: RunStore = {
      ...store,
      openChild: (parentId, child) => {
        if (refused === 0) {
          refused += 1
          return Promise.reject(new Error('db hiccup'))
        }
        return store.openChild(parentId, child)
      },
    }
    const { runId, handle } = await openRun({ store: flaky })
    let calls = 0
    await expect(
      handle.log.dataset('mods', () => (calls += 1)),
    ).rejects.toThrow('db hiccup')
    expect(calls).toBe(0)
    await expect(handle.log.dataset('mods', () => (calls += 1))).resolves.toBe(
      1,
    )
    expect(children(runId).map(c => c.status)).toEqual(['succeeded'])
  })

  test('a dataset name with a secret is stored redacted; an empty or over-200-character name throws', async () => {
    const secret = 'secret-value-123'
    const { runId, handle } = await openRun({
      redactor: createRedactor({ API_KEY: secret }).forRun(),
    })
    await handle.log.dataset(`mods-${secret}`, () => null)
    expect(children(runId).map(c => c.dataset)).toEqual(['mods-[REDACTED]'])
    await expect(handle.log.dataset('', () => null)).rejects.toThrow(TypeError)
    await expect(
      handle.log.dataset('d'.repeat(201), () => null),
    ).rejects.toThrow(TypeError)
  })

  test('flush waits for a dataset the handler did not await, and a rejecting one is not left unhandled', async () => {
    const { runId, handle } = await openRun()
    let release = () => {}
    const gate = new Promise<void>(resolve => (release = resolve))
    void handle.log.dataset('slow', async child => {
      await gate
      child.count({ fetched: 2 })
    })
    void handle.log.dataset('bad', async () => {
      await gate
      throw new Error('bad child')
    })
    const flushed = handle.flush()
    release()
    await flushed
    await handle.close(SUCCEEDED, new AbortController().signal)
    expect((await stored(runId)).run.fetched).toBe(2)
    expect(children(runId).map(c => [c.dataset, c.status])).toEqual([
      ['slow', 'succeeded'],
      ['bad', 'failed'],
    ])
  })
})

describe('disabledRunLog', () => {
  test('setLabel, setRawHash, addCost and dataset throw too', async () => {
    expect(() => {
      disabledRunLog.setLabel('x')
    }).toThrow('this job has runLog: false')
    expect(() => {
      disabledRunLog.setRawHash('x')
    }).toThrow('this job has runLog: false')
    expect(() => disabledRunLog.addCost({ usd: 1 })).toThrow(
      'this job has runLog: false',
    )
    await expect(
      (async () => disabledRunLog.dataset('x', () => 1))(),
    ).rejects.toThrow('this job has runLog: false')
  })

  test('every call throws', () => {
    expect(() => disabledRunLog.event('info', 's', 'm')).toThrow(
      'this job has runLog: false',
    )
    expect(() => {
      disabledRunLog.count({ fetched: 1 })
    }).toThrow('this job has runLog: false')
    expect(() => {
      disabledRunLog.protect('x')
    }).toThrow('this job has runLog: false')
  })
})
