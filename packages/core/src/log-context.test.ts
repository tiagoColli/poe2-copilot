import { setTimeout as sleep } from 'node:timers/promises'
import { describe, expect, test } from 'vitest'
import { logContext, withLogContext } from './log-context.ts'
import { createLogger } from './logger.ts'
import { capture } from './test-capture.ts'

function jsonLogger() {
  const out = capture()
  const log = createLogger(
    { level: 'info', nodeEnv: 'test', secrets: {} },
    out.stream,
  )
  return { out, log }
}

describe('withLogContext', () => {
  test('adds requestId and jobId inside withLogContext', () => {
    const { out, log } = jsonLogger()
    withLogContext({ requestId: 'r1' }, () => {
      log.info('req')
    })
    withLogContext({ jobId: 'j1' }, () => {
      log.info('job')
    })
    const [req, job] = out.lines()
    expect(req).toMatchObject({ requestId: 'r1', msg: 'req' })
    expect(req).not.toHaveProperty('jobId')
    expect(job).toMatchObject({ jobId: 'j1', msg: 'job' })
    expect(job).not.toHaveProperty('requestId')
  })

  test('keeps the outer requestId in a nested jobId context', () => {
    const { out, log } = jsonLogger()
    withLogContext({ requestId: 'r1' }, () => {
      withLogContext({ jobId: 'j1' }, () => {
        log.info('x')
      })
    })
    expect(out.lines()[0]).toMatchObject({ requestId: 'r1', jobId: 'j1' })
  })

  test('keeps ids across await', async () => {
    const { out, log } = jsonLogger()
    await withLogContext({ requestId: 'r1' }, async () => {
      await withLogContext({ jobId: 'j1' }, async () => {
        await sleep(1)
        log.info('x')
      })
    })
    expect(out.lines()[0]).toMatchObject({ requestId: 'r1', jobId: 'j1' })
  })

  test('logs without ids outside any context', () => {
    const { out, log } = jsonLogger()
    expect(logContext()).toEqual({})
    log.info('x')
    const [line] = out.lines()
    expect(line).not.toHaveProperty('requestId')
    expect(line).not.toHaveProperty('jobId')
  })

  test('a field given at the call site wins over the context', () => {
    const { out, log } = jsonLogger()
    withLogContext({ requestId: 'r1' }, () => {
      log.info({ requestId: 'call' }, 'x')
    })
    expect(out.lines()[0]).toHaveProperty('requestId', 'call')
  })

  test('keeps concurrent contexts apart', async () => {
    const { out, log } = jsonLogger()
    const run = (id: string, first: number, second: number) =>
      withLogContext({ requestId: id }, async () => {
        await sleep(first)
        log.info(`${id}-a`)
        await sleep(second)
        log.info(`${id}-b`)
      })
    await Promise.all([run('r1', 1, 10), run('r2', 5, 1)])
    const lines = out.lines()
    expect(lines).toHaveLength(4)
    for (const line of lines) {
      expect(String(line.msg).startsWith(String(line.requestId))).toBe(true)
    }
  })
})
