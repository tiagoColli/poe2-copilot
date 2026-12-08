import {
  createServer,
  request,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { createLogger } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import { PasteInputError, PasteRefusedError } from '@poe2/jobs'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
  type Mock,
} from 'vitest'
import type { FormEntry } from './forms.ts'
import {
  handleAdmin,
  MAX_ADMIN_BODY_BYTES,
  MAX_DRAIN_BYTES,
  MAX_PATCH_NOTE_REQUEST_BYTES,
} from './http.ts'
import type { AdminRefusal } from './refusals.ts'
import type {
  AdminHealth,
  AdminJob,
  AdminService,
  AdminStart,
} from './service.ts'

const RUN_ID = '01a2538b-ef26-7c0e-aa6e-197ce31b44ba'
const started = { runId: RUN_ID, jobId: 'j', started: true }
const NOW = new Date('2026-12-07T12:00:00Z')

const healthReply: AdminHealth = {
  now: NOW,
  database: 'localhost:5432/test',
  scheduler: { alive: true, lastHeartbeat: NOW },
  rawStore: { root: '/raw', files: 0, bytes: 0, alarmBytes: 1, over: false },
  jobs: [],
}
const jobReply = {
  name: 'set-game-version',
  form: 'game-version',
} as AdminJob
const formReply: FormEntry = {
  id: 'game-version',
  title: 'Game version date',
  job: 'set-game-version',
  route: 'POST /api/admin/jobs/set-game-version/start',
  input: {},
}
type RunStatus = NonNullable<Awaited<ReturnType<AdminService['run']>>>
type RunRow = Awaited<ReturnType<AdminService['runs']>>[number]

type FakeService = { [K in keyof AdminService]: Mock<AdminService[K]> }

function fakeService(): FakeService {
  return {
    health: vi.fn<AdminService['health']>(() => Promise.resolve(healthReply)),
    runs: vi.fn<AdminService['runs']>(() => Promise.resolve([])),
    run: vi.fn<AdminService['run']>(() => Promise.resolve(undefined)),
    jobs: vi.fn<AdminService['jobs']>(() => [jobReply]),
    start: vi.fn<AdminService['start']>(() => Promise.resolve(started)),
    forms: vi.fn<AdminService['forms']>(() => [formReply]),
    addPatchNote: vi.fn<AdminService['addPatchNote']>(() =>
      Promise.resolve<AdminStart>({ ...started, rawHash: 'f'.repeat(64) }),
    ),
  }
}

let service: ReturnType<typeof fakeService>
let server: Server
let base: string
let logs: Capture
let fallthrough: boolean

beforeEach(async () => {
  service = fakeService()
  logs = capture()
  fallthrough = false
  const handle = handleAdmin(
    service,
    createLogger({ level: 'info', nodeEnv: 'test', secrets: {} }, logs.stream),
  )
  server = createServer((req, res) => {
    void handle(req, res).then(handled => {
      if (!handled) {
        fallthrough = true
        res.writeHead(418).end()
      }
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
})

afterEach(async () => {
  await new Promise(resolve => server.close(resolve))
})

const post = (path: string, body: string, type = 'application/json') =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': type },
    body,
  })

const note = (body: string) =>
  JSON.stringify({
    url: 'https://www.pathofexile.com/forum/view-thread/1',
    title: '0.5.5h Patch Notes',
    date: '2026-12-01',
    format: 'html',
    body,
  })

const CHUNK = Buffer.alloc(64 * 1024, 0x20)

/**
 * Streams `bytes` of spaces as a POST body (chunked unless a length is
 * declared) and stops early when the server cuts the connection.
 */
async function push(
  path: string,
  bytes: number,
  headers: Record<string, string> = {},
): Promise<{ status: number | undefined; cut: boolean }> {
  const req = request(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
  })
  let status: number | undefined
  const link = { closed: false }
  const done = new Promise<void>(resolve => {
    req.on('socket', socket => {
      socket.on('close', () => {
        link.closed = true
        resolve()
      })
    })
  })
  const answered = new Promise<void>(resolve => {
    req.on('response', res => {
      status = res.statusCode
      res.on('end', resolve)
      res.resume()
    })
  })
  req.on('error', () => undefined)
  let sent = 0
  while (sent < bytes && !link.closed) {
    sent += CHUNK.length
    if (!req.write(CHUNK)) {
      await Promise.race([
        new Promise(resolve => req.once('drain', resolve)),
        done,
      ])
    }
  }
  const cut = sent < bytes || link.closed
  if (!link.closed) req.end()
  await Promise.race([
    done,
    answered,
    new Promise(resolve => setTimeout(resolve, 1000)),
  ])
  req.destroy()
  return { status, cut }
}

describe('handleAdmin', () => {
  test("T1: GET /api/admin/health answers 200 with the service's health", async () => {
    const res = await fetch(`${base}/api/admin/health`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(JSON.parse(JSON.stringify(healthReply)))
  })

  test('GET runs passes the parsed filters to the service and answers its rows', async () => {
    const row = { id: RUN_ID, job: 'noop' } as RunRow
    service.runs.mockResolvedValueOnce([row])
    const res = await fetch(
      `${base}/api/admin/runs?job=noop&trigger=admin&limit=5&from=2026-12-01&to=2026-12-02`,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([row])
    expect(service.runs).toHaveBeenCalledWith(
      expect.objectContaining({
        job: 'noop',
        trigger: 'admin',
        limit: 5,
        from: new Date('2026-12-01T00:00:00Z'),
        to: new Date('2026-12-02T00:00:00Z'),
      }),
    )
  })

  test('GET runs/:id answers the run the service found', async () => {
    const found = { run: { id: RUN_ID }, events: [] } as unknown as RunStatus
    service.run.mockResolvedValueOnce(found)
    const res = await fetch(`${base}/api/admin/runs/${RUN_ID}`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(found)
    expect(service.run).toHaveBeenCalledWith(RUN_ID)
  })

  test('GET jobs and GET forms answer the service lists', async () => {
    const jobsRes = await fetch(`${base}/api/admin/jobs`)
    expect(jobsRes.status).toBe(200)
    expect(await jobsRes.json()).toEqual([jobReply])
    const formsRes = await fetch(`${base}/api/admin/forms`)
    expect(formsRes.status).toBe(200)
    expect(await formsRes.json()).toEqual([formReply])
  })

  test('T2: a wrong method is 405 with Allow', async () => {
    const res = await fetch(`${base}/api/admin/health`, { method: 'POST' })
    expect(res.status).toBe(405)
    expect(res.headers.get('allow')).toBe('GET')
  })

  test('T3: an unknown admin path is 404, another path is not handled', async () => {
    const res = await fetch(`${base}/api/admin/nope`)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not_found' })
    expect(fallthrough).toBe(false)
    expect((await fetch(`${base}/other`)).status).toBe(418)
    expect(fallthrough).toBe(true)
  })

  test('T4: a start with text/plain is 415', async () => {
    const res = await post('/api/admin/jobs/x/start', '{}', 'text/plain')
    expect(res.status).toBe(415)
  })

  test('T5: invalid JSON is 400 invalid_json', async () => {
    const res = await post('/api/admin/jobs/x/start', '{nope')
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid_json' })
  })

  test.each([
    ['[]', ''],
    ['{"params":3}', 'params'],
    ['{"param":{}}', ''],
  ])(
    'T6: body %s is 400 invalid_input with field issues',
    async (body, field) => {
      const res = await post('/api/admin/jobs/x/start', body)
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({
        error: 'invalid_input',
        issues: [{ field, message: expect.any(String) as unknown }],
      })
      expect(service.start).not.toHaveBeenCalled()
    },
  )

  test.each([
    ['unknown_job', 404],
    ['not_on_demand', 409],
    ['form_only', 409],
    ['invalid_params', 400],
    ['bad_run_key', 422],
    ['queue_missing', 409],
    ['busy', 409],
  ] as const)(
    'T7: a refused start answers the mapped status with message and issues (%s)',
    async (kind, status) => {
      const refusal: AdminRefusal = {
        refused: kind,
        message: `no: ${kind}`,
        ...(kind === 'invalid_params'
          ? { issues: [{ path: ['label'], message: 'Required' }] }
          : {}),
      }
      service.start.mockResolvedValueOnce(refusal)
      const res = await post('/api/admin/jobs/x/start', '{"params":{}}')
      expect(res.status).toBe(status)
      const body: unknown = await res.json()
      expect(body).toMatchObject({ error: kind, message: `no: ${kind}` })
      if (kind === 'invalid_params') {
        expect(body).toMatchObject({
          issues: [{ field: 'label', message: 'Required' }],
        })
      }
    },
  )

  test('T8: GET /api/admin/runs/<not a uuid> is 404', async () => {
    const res = await fetch(`${base}/api/admin/runs/not-a-uuid`)
    expect(res.status).toBe(404)
    expect(service.run).toHaveBeenCalledWith('not-a-uuid')
  })

  test('T9: a badly encoded job name is 404, an encoded slash reaches the service', async () => {
    expect((await post('/api/admin/jobs/%E0/start', '{}')).status).toBe(404)
    expect((await post('/api/admin/jobs/a%2Fb/start', '{}')).status).toBe(202)
    expect(service.start).toHaveBeenCalledWith('a/b', undefined)
  })

  test('T10: the patch-note request cap and the decoded body cap', async () => {
    const tooBig = await post(
      '/api/admin/forms/patch-note',
      ' '.repeat(MAX_PATCH_NOTE_REQUEST_BYTES + 1),
    )
    expect(tooBig.status).toBe(413)

    const escaped = '\u0001'.repeat(400_000) + '"'.repeat(500_000)
    const request = note(escaped)
    expect(request.length).toBeGreaterThan(3 * 1024 * 1024)
    expect((await post('/api/admin/forms/patch-note', request)).status).toBe(
      202,
    )
    expect(service.addPatchNote).toHaveBeenCalledWith(
      expect.objectContaining({ body: escaped, replace: false }),
    )

    const over = await post(
      '/api/admin/forms/patch-note',
      note('a'.repeat(1_000_001)),
    )
    expect(over.status).toBe(413)
    expect(await over.json()).toEqual({
      error: 'payload_too_large',
      limit: 1_000_000,
    })
  })

  test('T11: an error from the service is 500 internal, logged and never echoed', async () => {
    service.health.mockRejectedValueOnce(new Error('secret postgres://u:p@h'))
    const res = await fetch(`${base}/api/admin/health`)
    expect(res.status).toBe(500)
    const text = await res.text()
    expect(JSON.parse(text)).toEqual({ error: 'internal' })
    expect(text).not.toContain('secret')
    expect(logs.text()).toContain('admin request failed')
  })

  test('T12: control characters in a run are escaped by JSON', async () => {
    service.run.mockResolvedValueOnce({
      run: { error: 'x\u001b[31m' },
    } as unknown as RunStatus)
    const res = await fetch(`${base}/api/admin/runs/${RUN_ID}`)
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('\\u001b')
  })

  test('T13: a start with an empty JSON body gives the service no params', async () => {
    const res = await post('/api/admin/jobs/set-game-version/start', '')
    expect(res.status).toBe(202)
    expect(service.start).toHaveBeenCalledWith('set-game-version', undefined)
  })

  test('a POST with no Content-Type is 415, even with an empty body', async () => {
    const res = await fetch(`${base}/api/admin/jobs/set-game-version/start`, {
      method: 'POST',
    })
    expect(res.status).toBe(415)
    expect(service.start).not.toHaveBeenCalled()
  })

  test('a declared Content-Length over the cap is 413 before the body is sent', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(`${base}/api/admin/jobs/x/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(MAX_ADMIN_BODY_BYTES + 1),
        },
      })
      req.on('response', res => {
        res.resume()
        resolve(res.statusCode ?? 0)
        req.destroy()
      })
      req.on('error', reject)
      req.flushHeaders()
    })
    expect(status).toBe(413)
    expect(service.start).not.toHaveBeenCalled()
  }, 2000)

  test.each([
    ['/api/admin/jobs/x/start', MAX_ADMIN_BODY_BYTES],
    ['/api/admin/forms/patch-note', MAX_PATCH_NOTE_REQUEST_BYTES],
  ])(
    'a chunked body over the cap of %s is 413 with no length declared',
    async (path, limit) => {
      const { status, cut } = await push(path, limit + CHUNK.length)
      expect({ status, cut }).toEqual({ status: 413, cut: false })
      expect(service.start).not.toHaveBeenCalled()
      expect(service.addPatchNote).not.toHaveBeenCalled()
    },
  )

  test.each([
    ['chunked', {}],
    ['declared', { 'Content-Length': String(512 * 1024 * 1024) }],
  ])(
    'a %s body that runs past the drain allowance has its connection cut',
    async (_kind, headers) => {
      const { cut } = await push(
        '/api/admin/jobs/x/start',
        MAX_ADMIN_BODY_BYTES + MAX_DRAIN_BYTES + 32 * 1024 * 1024,
        headers,
      )
      expect(cut).toBe(true)
      expect(service.start).not.toHaveBeenCalled()
    },
    20_000,
  )

  test('a reply that cannot be serialized is 500, not an empty success', async () => {
    service.health.mockResolvedValueOnce({
      ...healthReply,
      big: 1n,
    } as unknown as AdminHealth)
    const res = await fetch(`${base}/api/admin/health`)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'internal' })
  })

  test('a method named like an object property is 405, not a handler', async () => {
    const handle = handleAdmin(
      service,
      createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
    )
    const sent: { status?: number } = {}
    const res = {
      headersSent: false,
      writeHead(status: number) {
        sent.status = status
        return this
      },
      end() {
        return this
      },
    } as unknown as ServerResponse
    const req = {
      url: '/api/admin/health',
      method: 'constructor',
      headers: {},
    } as unknown as IncomingMessage
    await handle(req, res)
    expect(sent.status).toBe(405)
  })

  test('T14: a start the service answers started false is 202 with the existing run', async () => {
    service.start.mockResolvedValueOnce({ ...started, started: false })
    const res = await post('/api/admin/jobs/x/start', '{}')
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ ...started, started: false })
  })

  test('the patch note answers 400 with the paste issues and 409 when refused', async () => {
    service.addPatchNote.mockRejectedValueOnce(
      new PasteInputError([{ field: 'title', message: 'is required' }]),
    )
    const bad = await post('/api/admin/forms/patch-note', note('x'))
    expect(bad.status).toBe(400)
    expect(await bad.json()).toEqual({
      error: 'invalid_input',
      issues: [{ field: 'title', message: 'is required' }],
    })
    const wrongFormat = await post(
      '/api/admin/forms/patch-note',
      JSON.stringify({ ...JSON.parse(note('x')), format: 'pdf' }),
    )
    expect(wrongFormat.status).toBe(400)
    expect(await wrongFormat.json()).toEqual({
      error: 'invalid_input',
      issues: [{ field: 'format', message: expect.any(String) as unknown }],
    })
    service.addPatchNote.mockRejectedValueOnce(new PasteRefusedError('x'))
    const refused = await post('/api/admin/forms/patch-note', note('x'))
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ error: 'paste_refused' })
  })

  test('a refused patch-note start keeps the stored raw hash', async () => {
    service.addPatchNote.mockResolvedValueOnce({
      refused: 'queue_missing',
      message: 'restart the worker',
      rawHash: 'f'.repeat(64),
    })
    const res = await post('/api/admin/forms/patch-note', note('x'))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'queue_missing',
      message: 'restart the worker',
      rawHash: 'f'.repeat(64),
    })
  })

  test('GET runs with a bad query is 400 with the issues', async () => {
    const res = await fetch(`${base}/api/admin/runs?jobb=x`)
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'invalid_query' })
    expect(service.runs).not.toHaveBeenCalled()
  })
})
