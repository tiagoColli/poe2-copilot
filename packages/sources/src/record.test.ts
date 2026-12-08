import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Clock } from '@poe2/core'
import { snapshotFileProblems } from '@poe2/core/http-snapshots'
import { capture, type Capture } from '@poe2/core/testing'
import { SnapshotAgent } from 'undici'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { defineEndpoint, defineSource } from './define.ts'
import {
  entryParams,
  recordEntry,
  recordEntryAfter,
  recordEntryAt,
  trimOverview,
  type RecordEntry,
} from './fixtures.ts'
import { fetchSource } from './fetch.ts'
import { errorText } from './errors.ts'
import { recordList } from './fixtures.ts'
import { runRecord, selectEntries } from './record.ts'
import { replayClient } from './test-replay.ts'

const CONTACT = 'leak-check@example.com'
const ROWS = '[{"id":"x"}]'
const OLD = 'old file\n'
const TEN_LINES = Array.from({ length: 10 }, (_, at) => ({ id: String(at) }))

type Seen = { url: string; at: number; userAgent: string | undefined }

let server: Server
let base: string
let seen: Seen[]
let dir: string
let now: number
let sleeps: number[]
let errors: string[]
let out: Capture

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
  errors = []
  out = capture()
  now = 1_000_000
  const hits = new Map<string, number>()
  server = createServer((req, res) => {
    const url = req.url ?? ''
    seen.push({ url, at: now, userAgent: req.headers['user-agent'] })
    const hit = (hits.get(url) ?? 0) + 1
    hits.set(url, hit)
    const name = url.split('?')[0]?.split('/').at(-1)
    if (name === 'flaky' && hit === 1) {
      res.statusCode = 503
      res.end('down')
    } else if (name === 'missing') {
      res.statusCode = 404
      res.end(ROWS)
    } else if (name === 'denied') {
      res.statusCode = 401
      res.end('no')
    } else if (name === 'gzip') {
      res.setHeader('content-encoding', 'gzip')
      res.end(gzipSync(ROWS))
    } else if (name === 'echo') {
      res.end(JSON.stringify([{ id: req.headers['user-agent'] }]))
    } else if (name === 'drift') {
      res.end('[{"nope":1}]')
    } else if (name === 'overview') {
      res.end(JSON.stringify({ lines: TEN_LINES }))
    } else if (name === 'big') {
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify(
          Array.from({ length: 60_000 }, (_row, i) => ({
            id: `${String(i)}-${'x'.repeat(100)}`,
          })),
        ),
      )
    } else {
      res.setHeader('content-type', 'application/json')
      res.setHeader('etag', '"v1"')
      res.setHeader('set-cookie', 'sid=tok-c-9')
      res.setHeader('cf-ray', 'tok-ray-1-GRU')
      res.setHeader('report-to', '{"group":"cf-nel"}')
      res.end(ROWS)
    }
  })
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  dir = await mkdtemp(join(tmpdir(), 'poe2-record-'))
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  await rm(dir, { recursive: true, force: true })
})

function source(name: string, endpointNames: string[]) {
  return defineSource({
    name,
    origin: base,
    rateLimit: { rules: [{ hits: 1, periodS: 2, restrictS: 0 }] },
    cacheTtlMs: 300_000,
    endpoints: Object.fromEntries(
      endpointNames.map(endpoint => [
        endpoint,
        defineEndpoint({
          params: z.object({ key: z.string().optional() }),
          url: params =>
            `${base}/${name}/${endpoint}${params.key === undefined ? '' : `?key=${params.key}`}`,
          response: z.array(z.object({ id: z.string() })).min(1),
        }),
      ]),
    ),
  })
}

function entriesOf(name: string, endpointNames: string[]): RecordEntry[] {
  const adapter = source(name, endpointNames)
  return endpointNames.map(endpoint =>
    recordEntry(adapter, endpoint, {}, `${name}/${endpoint}.json`),
  )
}

function run(
  entries: readonly RecordEntry[],
  env: Record<string, string> = { HTTP_CONTACT: CONTACT },
) {
  return runRecord({
    env: { NODE_ENV: 'test', ...env },
    entries,
    dir,
    root: dir,
    clock,
    destination: out.stream,
    stderr: message => errors.push(message),
  })
}

const at = (file: string) => join(dir, ...file.split('/'))

async function exists(file: string): Promise<boolean> {
  return readFile(at(file)).then(
    () => true,
    () => false,
  )
}

async function parsed(file: string): Promise<unknown[]> {
  return JSON.parse(await readFile(at(file), 'utf8')) as unknown[]
}

async function putOld(file: string) {
  await mkdir(join(at(file), '..'), { recursive: true })
  await writeFile(at(file), OLD)
}

describe('runRecord', () => {
  test('three endpoints of one source are saved to three files, with the rate limit between them', async () => {
    expect(await run(entriesOf('s', ['a', 'b', 'c']))).toBe(0)
    expect(errors).toEqual([])
    for (const file of ['s/a.json', 's/b.json', 's/c.json']) {
      expect(await parsed(file)).toHaveLength(1)
      expect(snapshotFileProblems(await parsed(file))).toEqual([])
    }
    expect(sleeps).toEqual([2000, 2000])
    expect(seen.map(request => [request.url, request.at])).toEqual([
      ['/s/a', 1_000_000],
      ['/s/b', 1_002_000],
      ['/s/c', 1_004_000],
    ])
    for (const request of seen) expect(request.userAgent).toContain(CONTACT)
  })

  test('the contact is sent to the source and is not in the file, nor is a cookie or a cf-ray', async () => {
    expect(await run(entriesOf('s', ['a']))).toBe(0)
    expect(seen[0]?.userAgent).toContain(CONTACT)
    const text = await readFile(at('s/a.json'), 'utf8')
    for (const secret of ['leak-check', 'tok-c-9', 'tok-ray-1']) {
      expect(text).not.toContain(secret)
    }
    expect(snapshotFileProblems(JSON.parse(text))).toEqual([])
  })

  test('a 503 before the 200 saves nothing for that endpoint, keeps the old file and exits 1', async () => {
    await putOld('s/flaky.json')
    expect(await run(entriesOf('s', ['a', 'flaky', 'c']))).toBe(1)
    expect(await parsed('s/a.json')).toHaveLength(1)
    expect(await parsed('s/c.json')).toHaveLength(1)
    expect(await readFile(at('s/flaky.json'), 'utf8')).toBe(OLD)
    expect(errors).toEqual([
      's flaky (s/flaky.json): not saved: recorded 2 responses (503, 200)',
    ])
  })

  test("an entry's scrub rewrites the saved response body", async () => {
    const adapter = source('scrubbed', ['list'])
    const scrubbedRows = '[{"id":"stand-in"}]'
    const entry = recordEntry(adapter, 'list', {}, 'scrubbed/list.json', {
      scrub: body => {
        expect(body.toString()).toBe(ROWS)
        return Buffer.from(scrubbedRows)
      },
    })
    expect(await run([entry])).toBe(0)
    const stored = (await parsed('scrubbed/list.json')) as {
      snapshot: { responses: { body: string }[] }
    }[]
    const bodies = stored.flatMap(each =>
      each.snapshot.responses.map(response =>
        Buffer.from(response.body, 'base64').toString(),
      ),
    )
    expect(bodies).toEqual([scrubbedRows])
    expect(snapshotFileProblems(stored)).toEqual([])
    const { http, close } = await replayClient(at('scrubbed/list.json'), {
      adapters: [adapter],
    })
    try {
      const { data } = await fetchSource(http, adapter, 'list', {})
      expect(data).toEqual([{ id: 'stand-in' }])
    } finally {
      await close()
    }
  })

  test('an entry scrubbed with trimOverview saves 3 of 10 lines', async () => {
    const adapter = defineSource({
      name: 'ninja',
      origin: base,
      rateLimit: { rules: [{ hits: 1, periodS: 2, restrictS: 0 }] },
      cacheTtlMs: 300_000,
      endpoints: {
        overview: defineEndpoint({
          params: z.object({}),
          url: () => `${base}/ninja/overview`,
          response: z.object({ lines: z.array(z.object({ id: z.string() })) }),
        }),
      },
    })
    const entry = recordEntry(adapter, 'overview', {}, 'ninja/overview.json', {
      scrub: trimOverview,
    })
    expect(await run([entry])).toBe(0)
    expect(errors).toEqual([])
    const stored = (await parsed('ninja/overview.json')) as {
      snapshot: { responses: { body: string }[] }
    }[]
    const bodies = stored.flatMap(each =>
      each.snapshot.responses.map(
        response =>
          JSON.parse(
            Buffer.from(response.body, 'base64').toString(),
          ) as unknown,
      ),
    )
    expect(bodies).toEqual([{ lines: TEN_LINES.slice(0, 3) }])
  })

  test('a scrub that throws keeps the earlier fixture and leaves no unscrubbed file', async () => {
    const adapter = source('scrubbed', ['list'])
    await putOld('scrubbed/list.json')
    const entry = recordEntry(adapter, 'list', {}, 'scrubbed/list.json', {
      scrub: () => {
        throw new Error('not a page')
      },
    })
    expect(await run([entry])).toBe(1)
    expect(await readFile(at('scrubbed/list.json'), 'utf8')).toBe(OLD)
    expect(await readdir(at('scrubbed'))).toEqual(['list.json'])
    expect(errors).toEqual([
      'scrubbed list (scrubbed/list.json): not saved: not a page',
    ])
  })

  test('a 404 saves nothing and exits 1', async () => {
    expect(await run(entriesOf('s', ['missing']))).toBe(1)
    expect(await exists('s/missing.json')).toBe(false)
    expect(errors).toEqual([
      's missing (s/missing.json): not saved: status 404',
    ])
  })

  test('an unasked gzip saves nothing and exits 1', async () => {
    expect(await run(entriesOf('s', ['gzip']))).toBe(1)
    expect(await exists('s/gzip.json')).toBe(false)
    expect(errors).toEqual([
      's gzip (s/gzip.json): not saved: the response is compressed (content-encoding: gzip)',
    ])
  })

  test('a saved response that no longer matches the schema exits 1 and names the path', async () => {
    expect(await run(entriesOf('s', ['drift']))).toBe(1)
    expect(await parsed('s/drift.json')).toHaveLength(1)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('s drift (s/drift.json): saved, but s drift:')
    expect(errors[0]).toContain('does not match its schema ([0].id:')
  })

  test('without HTTP_CONTACT nothing is requested and it exits 1', async () => {
    expect(await run(entriesOf('s', ['a']), { HTTP_CONTACT: '' })).toBe(1)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('Invalid configuration')
    expect(errors[0]).toContain('HTTP_CONTACT')
    expect(seen).toHaveLength(0)
    expect(await exists('s/a.json')).toBe(false)
  })

  test('a 401 saves nothing and prints the client error with a scrubbed URL', async () => {
    const adapter = source('s', ['denied'])
    const entries = [
      recordEntry(adapter, 'denied', { key: 'tok-q-9' }, 's/denied.json'),
    ]
    expect(await run(entries)).toBe(1)
    expect(seen.map(request => request.url)).toEqual(['/s/denied?key=tok-q-9'])
    expect(await exists('s/denied.json')).toBe(false)
    expect(errors).toEqual([
      `s denied (s/denied.json): not saved: status 401: s: HTTP 401 for ${base}/s/denied?key=[REDACTED]`,
    ])
  })

  test('two entries with the same file stop the run before any request', async () => {
    const adapter = source('s', ['a', 'b'])
    const entries = [
      recordEntry(adapter, 'a', {}, 's/same.json'),
      recordEntry(adapter, 'b', {}, 's/same.json'),
    ]
    expect(await run(entries)).toBe(1)
    expect(errors).toEqual(['two record entries write s/same.json'])
    expect(seen).toHaveLength(0)
  })

  test('two adapters with one name stop the run before any request', async () => {
    const entries = [...entriesOf('s', ['a']), ...entriesOf('s', ['b'])]
    expect(await run(entries)).toBe(1)
    expect(errors).toEqual(['two source adapters are named s'])
    expect(seen).toHaveLength(0)
  })

  test('each source keeps its own limit when entries interleave', async () => {
    const a = source('a', ['one', 'two'])
    const b = source('b', ['one'])
    const entries = [
      recordEntry(a, 'one', {}, 'a/one.json'),
      recordEntry(b, 'one', {}, 'b/one.json'),
      recordEntry(a, 'two', {}, 'a/two.json'),
    ]
    expect(await run(entries)).toBe(0)
    expect(seen.map(request => [request.url, request.at])).toEqual([
      ['/a/one', 1_000_000],
      ['/b/one', 1_000_000],
      ['/a/two', 1_002_000],
    ])
    for (const { file } of entries) expect(await parsed(file)).toHaveLength(1)
  })

  test('two entries with one URL are two requests and two files', async () => {
    const adapter = source('s', ['a'])
    const entries = [
      recordEntry(adapter, 'a', {}, 's/one.json'),
      recordEntry(adapter, 'a', {}, 's/two.json'),
    ]
    expect(await run(entries)).toBe(0)
    expect(seen.map(request => request.url)).toEqual(['/s/a', '/s/a'])
    expect(await parsed('s/one.json')).toHaveLength(1)
    expect(await parsed('s/two.json')).toHaveLength(1)
  })

  test('a response that echoes the contact is not saved', async () => {
    await putOld('s/echo.json')
    expect(await run(entriesOf('s', ['echo']))).toBe(1)
    expect(await readFile(at('s/echo.json'), 'utf8')).toBe(OLD)
    expect(errors).toEqual([
      's echo (s/echo.json): not saved: the recorded body holds a value that must not be stored',
    ])
  })

  test('the contact is read from the .env file under the root', async () => {
    await writeFile(join(dir, '.env'), 'HTTP_CONTACT=env-file@example.com\n')
    expect(await run(entriesOf('s', ['a']), {})).toBe(0)
    expect(seen[0]?.userAgent).toContain('env-file@example.com')
  })

  test('an empty record list exits 1', async () => {
    expect(await run([])).toBe(1)
    expect(errors).toEqual(['the record list is empty'])
  })

  test.each([
    ['a parent folder', '../out.json'],
    ['an absolute path', '/tmp/out.json'],
    ['a drive path', 'C:/out.json'],
    ['a backslash', 's\\out.json'],
    ['no .json ending', 's/out.txt'],
    ['an empty segment', 's//out.json'],
    ['a leading ./', './out.json'],
    ['a . segment', 's/./out.json'],
    ['a folder that ends in a dot', 's./out.json'],
    ['a name Windows reserves', 's/CON.json'],
    ['a reserved name as a folder', 'nul/out.json'],
    ['a wildcard', 's/o*t.json'],
    ['a question mark', 's/o?t.json'],
    ['a space', 's/o t.json'],
    ['a NUL character', 's/o\u0000t.json'],
    ['a line break', 's/o\nt.json'],
  ])('a file with %s stops the run before any request', async (_name, file) => {
    const adapter = source('s', ['a'])
    expect(await run([recordEntry(adapter, 'a', {}, file)])).toBe(1)
    expect(errors).toEqual([
      `record entry file must be a relative .json path with / separators: ${file}`,
    ])
    expect(seen).toHaveLength(0)
  })

  test('two files that differ only in case count as the same file', async () => {
    const adapter = source('s', ['a', 'b'])
    const entries = [
      recordEntry(adapter, 'a', {}, 's/same.json'),
      recordEntry(adapter, 'b', {}, 's/Same.json'),
    ]
    expect(await run(entries)).toBe(1)
    expect(errors).toEqual(['two record entries write s/Same.json'])
    expect(seen).toHaveLength(0)
  })

  test('a file that cannot be written is reported and the others still run', async () => {
    await writeFile(join(dir, 's'), 'a file where the folder should be')
    const entries = [...entriesOf('s', ['a']), ...entriesOf('t', ['b'])]
    expect(await run(entries)).toBe(1)
    expect(await parsed('t/b.json')).toHaveLength(1)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(/^s a \(s\/a\.json\): not saved: .*E[A-Z]+/)
  })

  test('a source that refuses the connection is reported with a reason', async () => {
    const closed = createServer()
    await new Promise<void>(resolve => {
      closed.listen(0, '127.0.0.1', resolve)
    })
    const { port } = closed.address() as AddressInfo
    await new Promise(resolve => closed.close(resolve))
    const adapter = defineSource({
      name: 's',
      origin: `http://127.0.0.1:${String(port)}`,
      rateLimit: { rules: [{ hits: 1, periodS: 2, restrictS: 0 }] },
      cacheTtlMs: 0,
      endpoints: {
        down: defineEndpoint({
          params: z.object({}),
          url: () => `http://127.0.0.1:${String(port)}/down`,
          response: z.unknown(),
        }),
      },
    })
    expect(await run([recordEntry(adapter, 'down', {}, 's/down.json')])).toBe(1)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(
      /^s down \(s\/down\.json\): not saved: recorded no request: .*ECONNREFUSED/,
    )
  }, 15_000)

  test.each([
    [
      'an error with no message',
      Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' }),
      'AggregateError (ECONNREFUSED)',
    ],
    [
      'an error with a cause',
      new Error('outer', { cause: new Error('inner') }),
      'outer: inner',
    ],
    [
      'a cause with no message',
      new Error('outer', {
        cause: Object.assign(new AggregateError([]), { code: 'ETIMEDOUT' }),
      }),
      'outer: AggregateError (ETIMEDOUT)',
    ],
    [
      'a cause that is not an error',
      new Error('outer', { cause: 'x' }),
      'outer',
    ],
    ['a thrown string', 'plain', 'plain'],
  ])('%s is printed with a reason', (_name, error, text) => {
    expect(errorText(error)).toBe(text)
  })

  test('every recorder is closed, even when one close fails', async () => {
    const close = vi
      .spyOn(SnapshotAgent.prototype, 'close')
      .mockRejectedValueOnce(new Error('close failed'))
    try {
      const entries = [...entriesOf('s', ['a']), ...entriesOf('t', ['b'])]
      expect(await run(entries)).toBe(0)
      expect(errors).toEqual([])
      expect(close).toHaveBeenCalledTimes(2)
    } finally {
      close.mockRestore()
    }
  })

  test('a secret from the environment never reaches stderr', async () => {
    const secret = 'postgres://user:tok-db-1@db.test:5432/app'
    const entries = [
      recordEntry(source(secret, ['a']), 'a', {}, 's/a.json'),
      recordEntry(source(secret, ['b']), 'b', {}, 's/b.json'),
    ]
    expect(
      await run(entries, { HTTP_CONTACT: CONTACT, DATABASE_URL: secret }),
    ).toBe(1)
    expect(errors).toEqual(['two source adapters are named [REDACTED]'])
    expect(errors[0]).not.toContain('tok-db-1')
  })

  test('files outside the record list are untouched', async () => {
    await putOld('s/other.json')
    await putOld('unlisted/x.json')
    expect(await run(entriesOf('s', ['a']))).toBe(0)
    expect(await readFile(at('s/other.json'), 'utf8')).toBe(OLD)
    expect(await readFile(at('unlisted/x.json'), 'utf8')).toBe(OLD)
  })

  test('an entry whose params fail the schema is reported and the others still run', async () => {
    const adapter = source('s', ['a', 'b'])
    const entries = [
      recordEntry(adapter, 'a', { key: 7 } as never, 's/a.json'),
      recordEntry(adapter, 'b', {}, 's/b.json'),
    ]
    expect(await run(entries)).toBe(1)
    expect(await exists('s/a.json')).toBe(false)
    expect(await parsed('s/b.json')).toHaveLength(1)
    expect(seen.map(request => request.url)).toEqual(['/s/b'])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain(
      's a (s/a.json): not saved: recorded no request: invalid params (key:',
    )
  })
})

describe('runRecord: an entry recorded after another', () => {
  const firstId = (rows: { id: string }[]) => ({ key: rows[0]?.id })

  test('an entry after list is fetched with params built from the recorded list', async () => {
    const adapter = source('s', ['list', 'item'])
    const entries = [
      recordEntry(adapter, 'list', {}, 's/list.json'),
      recordEntryAfter(adapter, 'item', 'list', firstId, 's/item.json'),
    ]
    expect(await run(entries)).toBe(0)
    expect(errors).toEqual([])
    expect(seen.map(request => request.url)).toEqual([
      '/s/list',
      '/s/item?key=x',
    ])
    expect(await parsed('s/list.json')).toHaveLength(1)
    expect(await parsed('s/item.json')).toHaveLength(1)
  })

  test('an entry after a list that was not saved is not requested', async () => {
    const adapter = source('s', ['flaky', 'item'])
    const entries = [
      recordEntry(adapter, 'flaky', {}, 's/flaky.json'),
      recordEntryAfter(adapter, 'item', 'flaky', firstId, 's/item.json'),
    ]
    expect(await run(entries)).toBe(1)
    expect(seen.map(request => request.url)).toEqual(['/s/flaky', '/s/flaky'])
    expect(await exists('s/item.json')).toBe(false)
    expect(errors).toEqual([
      's flaky (s/flaky.json): not saved: recorded 2 responses (503, 200)',
      's item (s/item.json): not saved: needs flaky',
    ])
  })

  test('an entry after a list saved with a schema problem is not requested', async () => {
    const adapter = source('s', ['drift', 'item'])
    const entries = [
      recordEntry(adapter, 'drift', {}, 's/drift.json'),
      recordEntryAfter(adapter, 'item', 'drift', firstId, 's/item.json'),
    ]
    expect(await run(entries)).toBe(1)
    expect(seen.map(request => request.url)).toEqual(['/s/drift'])
    expect(errors).toHaveLength(2)
    expect(errors[0]).toContain('s drift (s/drift.json): saved, but')
    expect(errors[1]).toBe('s item (s/item.json): not saved: needs drift')
  })

  test.each([
    ['placed after it', true],
    ['absent', false],
  ])(
    'an entry whose list entry is %s stops the run before any request',
    async (_name, listAfter) => {
      const adapter = source('s', ['list', 'item'])
      const item = recordEntryAfter(
        adapter,
        'item',
        'list',
        firstId,
        's/item.json',
      )
      const entries = listAfter
        ? [item, recordEntry(adapter, 'list', {}, 's/list.json')]
        : [item]
      expect(await run(entries)).toBe(1)
      expect(seen).toHaveLength(0)
      expect(errors).toEqual([
        's item (s/item.json) needs list, which no earlier entry of the same adapter records',
      ])
    },
  )

  test("another adapter's list never feeds the entry", async () => {
    const a = source('a', ['list'])
    const b = source('b', ['list', 'item'])
    const entries = [
      recordEntry(a, 'list', {}, 'a/list.json'),
      recordEntryAfter(b, 'item', 'list', firstId, 'b/item.json'),
    ]
    expect(await run(entries)).toBe(1)
    expect(seen).toHaveLength(0)
    expect(errors).toEqual([
      'b item (b/item.json) needs list, which no earlier entry of the same adapter records',
    ])
  })

  test('a resolver that throws fails its entry only, with no request for it', async () => {
    const adapter = source('s', ['list', 'item', 'other'])
    const entries = [
      recordEntry(adapter, 'list', {}, 's/list.json'),
      recordEntryAfter(
        adapter,
        'item',
        'list',
        () => {
          throw new Error('boom')
        },
        's/item.json',
      ),
      recordEntry(adapter, 'other', {}, 's/other.json'),
    ]
    expect(await run(entries)).toBe(1)
    expect(seen.map(request => request.url)).toEqual(['/s/list', '/s/other'])
    expect(await exists('s/item.json')).toBe(false)
    expect(await parsed('s/other.json')).toHaveLength(1)
    expect(errors).toEqual(['s item (s/item.json): not saved: boom'])
  })

  test('a resolver that returns invalid params is reported as invalid params', async () => {
    const adapter = source('s', ['list', 'item'])
    const entries = [
      recordEntry(adapter, 'list', {}, 's/list.json'),
      recordEntryAfter(
        adapter,
        'item',
        'list',
        () => ({ key: 7 }) as never,
        's/item.json',
      ),
    ]
    expect(await run(entries)).toBe(1)
    expect(seen.map(request => request.url)).toEqual(['/s/list'])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain(
      's item (s/item.json): not saved: recorded no request: invalid params (key:',
    )
  })

  test("the entry's file holds only its own request", async () => {
    const adapter = source('s', ['list', 'item'])
    const entries = [
      recordEntry(adapter, 'list', {}, 's/list.json'),
      recordEntryAfter(adapter, 'item', 'list', firstId, 's/item.json'),
    ]
    expect(await run(entries)).toBe(0)
    const stored = (await parsed('s/item.json')) as {
      snapshot: { request: { url: string } }
    }[]
    expect(stored.map(each => each.snapshot.request.url)).toEqual([
      `${base}/s/item?key=x`,
    ])
  })

  test('two entries after one list share its data and list is requested once', async () => {
    const adapter = source('s', ['list', 'item', 'other'])
    const resolved: unknown[] = []
    const keep = (rows: { id: string }[]) => {
      resolved.push(rows)
      return firstId(rows)
    }
    const entries = [
      recordEntry(adapter, 'list', {}, 's/list.json'),
      recordEntryAfter(adapter, 'item', 'list', keep, 's/item.json'),
      recordEntryAfter(adapter, 'other', 'list', keep, 's/other.json'),
    ]
    expect(await run(entries)).toBe(0)
    expect(seen.map(request => request.url)).toEqual([
      '/s/list',
      '/s/item?key=x',
      '/s/other?key=x',
    ])
    expect(resolved).toEqual([[{ id: 'x' }], [{ id: 'x' }]])
    expect(resolved[0]).toBe(resolved[1])
  })

  test('an entry after an endpoint two earlier entries record stops the run before any request', async () => {
    const adapter = source('s', ['list', 'item'])
    const entries = [
      recordEntry(adapter, 'list', {}, 's/list.json'),
      recordEntry(adapter, 'list', { key: 'b' }, 's/list-b.json'),
      recordEntryAfter(adapter, 'item', 'list', firstId, 's/item.json'),
    ]
    expect(await run(entries)).toBe(1)
    expect(seen).toHaveLength(0)
    expect(errors).toEqual([
      's item (s/item.json) needs list, which two earlier entries of the same adapter record',
    ])
  })
})

describe('runRecord: a POST endpoint', () => {
  function searchAdapter() {
    return defineSource({
      name: 'finder',
      origin: base,
      rateLimit: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }] },
      cacheTtlMs: 300_000,
      endpoints: {
        search: defineEndpoint({
          method: 'POST',
          params: z.object({ q: z.string() }),
          url: () => `${base}/finder/search`,
          body: params => ({ query: params.q }),
          response: z.array(z.object({ id: z.string() })).min(1),
        }),
      },
    })
  }

  async function recorded() {
    const adapter = searchAdapter()
    const code = await run([
      recordEntry(adapter, 'search', { q: 'x' }, 'finder/search.json'),
    ])
    return { adapter, code }
  }

  test('a POST entry is recorded with its request body and no request header', async () => {
    const { code } = await recorded()
    expect(errors).toEqual([])
    expect(code).toBe(0)
    const file = await parsed('finder/search.json')
    expect(file).toHaveLength(1)
    expect(file[0]).toMatchObject({
      snapshot: {
        request: {
          method: 'POST',
          url: `${base}/finder/search`,
          body: '{"query":"x"}',
          headers: {},
        },
      },
    })
    expect(snapshotFileProblems(file)).toEqual([])
    expect(await readFile(at('finder/search.json'), 'utf8')).not.toContain(
      'leak-check',
    )
    expect(seen).toHaveLength(1)
  })

  test('the recorded POST replays through replayClient and fetchSource', async () => {
    const { adapter } = await recorded()
    const replay = await replayClient(at('finder/search.json'), {
      adapters: [adapter],
    })
    const result = await fetchSource(replay.http, adapter, 'search', { q: 'x' })
    expect(result.data).toEqual([{ id: 'x' }])
    expect(result.cache).toBe('bypass')
    expect(seen).toHaveLength(1)
    await replay.close()
  })

  test('other params find no snapshot and make no request', async () => {
    const { adapter } = await recorded()
    const replay = await replayClient(at('finder/search.json'), {
      adapters: [adapter],
    })
    await expect(
      fetchSource(replay.http, adapter, 'search', { q: 'y' }),
    ).rejects.toThrow(/No snapshot found for POST/)
    expect(seen).toHaveLength(1)
    await replay.close()
  })
})

describe('recording with a trim', () => {
  function bigEntry(trim: (body: Buffer) => Buffer): RecordEntry {
    const [entry] = entriesOf('trimmed', ['big'])
    if (entry === undefined) throw new Error('no entry')
    return { ...entry, trim }
  }

  test('a transformBody that shrinks a 6 MB body is saved', async () => {
    const keepFirst = (body: Buffer) =>
      Buffer.from(
        JSON.stringify((JSON.parse(body.toString()) as unknown[]).slice(0, 1)),
      )
    expect(await run([bigEntry(keepFirst)])).toBe(0)
    expect(errors).toEqual([])
    const [saved] = JSON.parse(
      await readFile(at('trimmed/big.json'), 'utf8'),
    ) as { snapshot: { responses: { body: string }[] } }[]
    const body = Buffer.from(
      saved?.snapshot.responses[0]?.body ?? '',
      'base64',
    ).toString()
    expect(JSON.parse(body)).toEqual([{ id: `0-${'x'.repeat(100)}` }])
  })

  test('a trim that leaves the body at 6 MB is refused', async () => {
    expect(await run([bigEntry(body => body)])).toBe(1)
    expect(errors).toEqual([
      'trimmed big (trimmed/big.json): not saved: the response body is larger than 5 MB',
    ])
    expect(await exists('trimmed/big.json')).toBe(false)
  })

  test('a trimmed body that breaks the schema is reported and not saved', async () => {
    expect(await run([bigEntry(() => Buffer.from('[]'))])).toBe(1)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain(
      'trimmed big (trimmed/big.json): not saved: trimmed fixture no longer matches its schema',
    )
    expect(await exists('trimmed/big.json')).toBe(false)
  })

  test('a trim that throws is reported with its message', async () => {
    const missing = () => {
      throw new Error('repoe base_items: seed FourRing1 is missing')
    }
    expect(await run([bigEntry(missing)])).toBe(1)
    expect(errors).toEqual([
      'trimmed big (trimmed/big.json): not saved: repoe base_items: seed FourRing1 is missing',
    ])
  })
})

describe('recording with a trim through the helpers', () => {
  const trimmedRows = '[{"id":"cut"}]'
  const trimToCut = () => Buffer.from(trimmedRows)

  async function savedBodies(file: string): Promise<string[]> {
    const stored = (await parsed(file)) as {
      snapshot: { responses: { body: string }[] }
    }[]
    return stored.flatMap(each =>
      each.snapshot.responses.map(response =>
        Buffer.from(response.body, 'base64').toString(),
      ),
    )
  }

  test('an entry built with recordEntryAfter and a trim saves the trimmed body', async () => {
    const adapter = source('s', ['list', 'item'])
    const entries = [
      recordEntry(adapter, 'list', {}, 's/list.json'),
      recordEntryAfter(
        adapter,
        'item',
        'list',
        rows => ({ key: rows[0]?.id }),
        's/item.json',
        { trim: trimToCut },
      ),
    ]
    expect(await run(entries)).toBe(0)
    expect(await savedBodies('s/item.json')).toEqual([trimmedRows])
  })

  test('a trim that breaks the schema through recordEntry is not saved', async () => {
    const adapter = source('s', ['list'])
    const entry = recordEntry(adapter, 'list', {}, 's/list.json', {
      trim: () => Buffer.from('[]'),
    })
    expect(await run([entry])).toBe(1)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain(
      'not saved: trimmed fixture no longer matches its schema',
    )
    expect(await exists('s/list.json')).toBe(false)
  })

  test('a scrub and a trim together: the saved body is trimmed, then scrubbed', async () => {
    const adapter = source('s', ['list'])
    const entry = recordEntry(adapter, 'list', {}, 's/list.json', {
      trim: trimToCut,
      scrub: body =>
        Buffer.from(body.toString().replace('cut', 'cut-scrubbed')),
    })
    expect(await run([entry])).toBe(0)
    expect(await savedBodies('s/list.json')).toEqual([
      '[{"id":"cut-scrubbed"}]',
    ])
  })

  test('an entry built with recordEntryAt keeps its trim and scrub', async () => {
    const adapter = source('s', ['list'])
    const entry = recordEntryAt(adapter, 'list', () => ({}), 's/list.json', {
      trim: trimToCut,
      scrub: body =>
        Buffer.from(body.toString().replace('cut', 'cut-scrubbed')),
    })
    expect(await run([entry])).toBe(0)
    expect(await savedBodies('s/list.json')).toEqual([
      '[{"id":"cut-scrubbed"}]',
    ])
  })
})

describe('entries built from the clock', () => {
  const byHour = (at: Date) => ({ key: String(at.getUTCHours()) })

  test('an entry built from the clock is requested with the run clock’s time', async () => {
    now = Date.parse('2026-12-07T13:30:00Z')
    const adapter = source('s', ['item'])
    const entries = [recordEntryAt(adapter, 'item', byHour, 's/item.json')]
    expect(await run(entries)).toBe(0)
    expect(errors).toEqual([])
    expect(seen.map(request => request.url)).toEqual(['/s/item?key=13'])
    expect(await parsed('s/item.json')).toHaveLength(1)
  })

  test('entryParams builds a clock entry’s params from the time it is given', () => {
    const entry = recordEntryAt(source('s', ['item']), 'item', byHour, 'x.json')
    expect(
      entryParams(entry, new Map(), new Date('2026-12-07T07:00:00Z')),
    ).toEqual({ ok: true, params: { key: '7' } })
  })

  test('an entry with both paramsAt and after stops the run before any request', async () => {
    const adapter = source('s', ['list', 'item'])
    const entries = [
      recordEntry(adapter, 'list', {}, 's/list.json'),
      {
        ...recordEntryAt(adapter, 'item', byHour, 's/item.json'),
        after: { endpoint: 'list', params: () => ({}) },
      },
    ]
    expect(await run(entries)).toBe(1)
    expect(seen).toHaveLength(0)
    expect(errors).toEqual([
      's item (s/item.json) has more than one of params, after and paramsAt',
    ])
  })

  test('a paramsAt that throws saves nothing for its entry and the next entries are still recorded', async () => {
    const adapter = source('s', ['item', 'list'])
    const entries = [
      recordEntryAt(
        adapter,
        'item',
        () => {
          throw new Error('no hour yet')
        },
        's/item.json',
      ),
      recordEntry(adapter, 'list', {}, 's/list.json'),
    ]
    expect(await run(entries)).toBe(1)
    expect(errors).toEqual(['s item (s/item.json): not saved: no hour yet'])
    expect(seen.map(request => request.url)).toEqual(['/s/list'])
    expect(await exists('s/item.json')).toBe(false)
    expect(await exists('s/list.json')).toBe(true)
  })
})

describe('a declared 404 entry', () => {
  const noParams = () => ({})
  type Stored = { snapshot: { responses: { statusCode: number }[] } }[]

  async function statusesOf(file: string): Promise<number[]> {
    const stored = (await parsed(file)) as Stored
    return stored.flatMap(({ snapshot }) =>
      snapshot.responses.map(response => response.statusCode),
    )
  }

  test('a declared 404 entry answered 404 is saved and the run exits 0', async () => {
    const adapter = source('s', ['missing'])
    const entries = [
      recordEntryAt(adapter, 'missing', noParams, 's/missing.json', {
        status: 404,
      }),
    ]
    expect(await run(entries)).toBe(0)
    expect(errors).toEqual([])
    expect(await statusesOf('s/missing.json')).toEqual([404])
    expect(snapshotFileProblems(await parsed('s/missing.json'))).toEqual([])
    expect(out.lines()).toContainEqual(
      expect.objectContaining({
        msg: 'fixture saved',
        source: 's',
        endpoint: 'missing',
        file: 's/missing.json',
      }),
    )
  })

  test('a declared 404 entry answered 200 is not saved and names both statuses', async () => {
    const adapter = source('s', ['item'])
    const entries = [
      recordEntryAt(adapter, 'item', noParams, 's/item.json', { status: 404 }),
    ]
    expect(await run(entries)).toBe(1)
    expect(errors).toEqual([
      's item (s/item.json): not saved: expected HTTP 404, got 200',
    ])
    expect(await exists('s/item.json')).toBe(false)
  })

  test('an entry without a status answered 404 is not saved', async () => {
    const adapter = source('s', ['missing'])
    const entries = [recordEntry(adapter, 'missing', {}, 's/missing.json')]
    expect(await run(entries)).toBe(1)
    expect(errors).toEqual([
      's missing (s/missing.json): not saved: status 404',
    ])
    expect(await exists('s/missing.json')).toBe(false)
  })

  test('a declared 404 keeps no data, so an entry after it is not requested', async () => {
    const adapter = source('s', ['missing', 'item'])
    const entries = [
      recordEntryAt(adapter, 'missing', noParams, 's/missing.json', {
        status: 404,
      }),
      recordEntryAfter(
        adapter,
        'item',
        'missing',
        () => ({ key: 'x' }),
        's/item.json',
      ),
    ]
    expect(await run(entries)).toBe(1)
    expect(seen.map(request => request.url)).toEqual(['/s/missing'])
    expect(errors).toEqual(['s item (s/item.json): not saved: needs missing'])
  })

  test('a declared 404 entry whose request fails is not saved, names the failure, and later entries are still recorded', async () => {
    const adapter = source('s', ['missing', 'list'])
    const entries = [
      recordEntryAt(
        adapter,
        'missing',
        () => ({ key: 5 }) as never,
        's/missing.json',
        {
          status: 404,
        },
      ),
      recordEntry(adapter, 'list', {}, 's/list.json'),
    ]
    expect(await run(entries)).toBe(1)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain(
      's missing (s/missing.json): not saved: recorded no request: invalid params (key:',
    )
    expect(seen.map(request => request.url)).toEqual(['/s/list'])
    expect(await exists('s/missing.json')).toBe(false)
    expect(await exists('s/list.json')).toBe(true)
  })

  test('a declared 404 entry with a scrub saves the scrubbed body', async () => {
    const adapter = source('s', ['missing'])
    const entries = [
      recordEntryAt(adapter, 'missing', noParams, 's/missing.json', {
        status: 404,
        scrub: body => Buffer.from(body.toString().replace('x', 'scrubbed')),
      }),
    ]
    expect(await run(entries)).toBe(0)
    const [stored] = (await parsed('s/missing.json')) as {
      snapshot: { responses: { body: string }[] }
    }[]
    const body = stored?.snapshot.responses[0]?.body ?? ''
    expect(Buffer.from(body, 'base64').toString()).toBe('[{"id":"scrubbed"}]')
  })

  test('an entry with a declared status and a trim stops the run before any request', async () => {
    const adapter = source('s', ['missing'])
    const entries: RecordEntry[] = [
      {
        ...recordEntryAt(adapter, 'missing', noParams, 's/missing.json', {
          status: 404,
        }),
        trim: body => body,
      },
    ]
    expect(await run(entries)).toBe(1)
    expect(seen).toHaveLength(0)
    expect(errors).toEqual([
      's missing (s/missing.json) declares status 404 and a trim',
    ])
  })
})

describe('selectEntries', () => {
  const names = (list: readonly RecordEntry[]) =>
    list.map(entry => `${entry.adapter.name} ${entry.endpoint}`)

  test('RF1: no arguments keep every entry', () => {
    expect(selectEntries(recordList, [])).toBe(recordList)
  })

  test.each([
    ['RF2', ['--source', 'trade2']],
    ['RF3', ['--', '--source', 'trade2']],
  ])('%s: --source keeps one source’s entries in list order', (_name, args) => {
    const chosen = selectEntries(recordList, args)
    expect(chosen.length).toBeGreaterThanOrEqual(1)
    expect(chosen.every(entry => entry.adapter.name === 'trade2')).toBe(true)
    expect(names(chosen)).toEqual(
      names(recordList.filter(entry => entry.adapter.name === 'trade2')),
    )
  })

  test('RF4: an unknown source throws', () => {
    expect(() => selectEntries(recordList, ['--source', 'nope'])).toThrow(
      'unknown source nope',
    )
  })

  test.each([
    ['RF5 no value', ['--source']],
    ['RF5 a flag as value', ['--source', '--x']],
    ['RF6 unknown flag', ['--other']],
    ['two values', ['--source', 'trade2', 'extra']],
  ])('%s throws', (_name, args) => {
    expect(() => selectEntries(recordList, args)).toThrow()
  })

  test('RF7: a source with chained entries keeps every chain', () => {
    const chosen = selectEntries(recordList, ['--source', 'poe-ninja'])
    expect(chosen).toHaveLength(4)
    chosen.forEach((entry, at) => {
      if (entry.after === undefined) return
      const needed = entry.after.endpoint
      expect(chosen.slice(0, at).some(e => e.endpoint === needed)).toBe(true)
    })
  })
})
