import { createLogger, type Logger } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import { beforeEach, describe, expect, test } from 'vitest'
import { runTool, type Transport } from './run-tool.ts'
import { SECRET_DETAIL, testRegistry } from './test-tools.ts'

let out: Capture
let logger: Logger

beforeEach(() => {
  out = capture()
  logger = createLogger(
    { level: 'debug', nodeEnv: 'test', secrets: {} },
    out.stream,
  )
})

function run(name: string, input: unknown, transport: Transport = 'http') {
  return runTool(testRegistry, name, input, { logger, transport })
}

const CALL_KEYS = [
  'durationMs',
  'hostname',
  'level',
  'msg',
  'ok',
  'pid',
  'requestId',
  'time',
  'tool',
  'transport',
]

function callLines() {
  return out.lines().filter(line => line.msg === 'tool call')
}

function expectOneCallLine(ok: boolean) {
  const lines = callLines()
  expect(lines).toHaveLength(1)
  expect(Object.keys(lines[0] ?? {}).sort()).toEqual(CALL_KEYS)
  expect(lines[0]?.ok).toBe(ok)
}

describe('runTool', () => {
  test('logs one tool call line with tool, transport, durationMs, ok and requestId', async () => {
    const outcome = await run('ping', { message: 'hi' }, 'mcp-http')
    expect(outcome.kind).toBe('ok')
    const lines = out.lines()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({
      level: 30,
      msg: 'tool call',
      tool: 'ping',
      transport: 'mcp-http',
      ok: true,
      requestId: outcome.requestId,
    })
    expect(lines[0]?.durationMs).toBeGreaterThanOrEqual(0)
    expectOneCallLine(true)
    expect(outcome.requestId).toMatch(/^[0-9a-f-]{36}$/)
  })

  test('never logs the input or the result', async () => {
    const outcome = await run('ping', { message: 'SENTINEL-in-9f' })
    expect(outcome).toMatchObject({
      kind: 'ok',
      value: { message: 'SENTINEL-in-9f' },
    })
    expect(out.text()).not.toContain('SENTINEL-in-9f')
  })

  test('logs ok false for invalid input, without the input', async () => {
    const outcome = await run('ping', { message: 5, note: 'SENTINEL-bad-3' })
    expect(outcome.kind).toBe('invalid_input')
    expectOneCallLine(false)
    expect(out.text()).not.toContain('SENTINEL-bad-3')
  })

  test('logs an unknown tool once with its name', async () => {
    const outcome = await run('nope', {})
    expect(outcome.kind).toBe('unknown_tool')
    expectOneCallLine(false)
    expect(callLines()[0]?.tool).toBe('nope')
  })

  test('caps the logged name of an unknown tool at 128 characters', async () => {
    await run('x'.repeat(10_000), {})
    const [line] = callLines()
    expect(line?.tool).toBe('x'.repeat(128))
  })

  test('returns a ToolError message without an error line', async () => {
    const outcome = await run('fails', {})
    expect(outcome).toMatchObject({
      kind: 'tool_error',
      message: 'unknown item',
    })
    expect(out.lines()).toHaveLength(1)
    expectOneCallLine(false)
  })

  test('logs the stack of an unexpected error and hides its message', async () => {
    const outcome = await run('crashes', {})
    expect(outcome).toEqual({ kind: 'failed', requestId: outcome.requestId })
    expect(JSON.stringify(outcome)).not.toContain('secret-detail-7')
    const error = out.lines().find(line => line.level === 50)
    expect(error).toMatchObject({
      msg: 'tool failed',
      tool: 'crashes',
      requestId: outcome.requestId,
      err: { message: SECRET_DETAIL },
    })
    expect(error).toHaveProperty('err.stack', expect.stringContaining('Error:'))
    expectOneCallLine(false)
  })

  test.each([
    ['undefined', null],
    ['date', '2026-01-02T03:04:05.000Z'],
  ])('turns a %s result into JSON', async (kind, value) => {
    expect(await run('returns', { kind })).toMatchObject({ kind: 'ok', value })
  })

  test('fails on a result JSON cannot hold', async () => {
    const outcome = await run('returns', { kind: 'bigint' })
    expect(outcome.kind).toBe('failed')
    expect(out.lines().filter(line => line.level === 50)).toHaveLength(1)
    expectOneCallLine(false)
  })

  test('gives each concurrent call its own requestId', async () => {
    const [a, b] = await Promise.all([
      run('returns', { kind: 'echo' }),
      run('returns', { kind: 'echo' }),
    ])
    expect(a.requestId).not.toBe(b.requestId)
    expect(a).toMatchObject({ value: { requestId: a.requestId } })
    expect(b).toMatchObject({ value: { requestId: b.requestId } })
    expect(
      callLines()
        .map(line => line.requestId)
        .sort(),
    ).toEqual([a.requestId, b.requestId].sort())
  })
})
