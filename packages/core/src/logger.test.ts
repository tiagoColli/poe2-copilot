import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { configSchema, loadConfig, parseConfig, secretKeys } from './config.ts'
import {
  createLogger,
  loggerSettings,
  scrubEnvSecrets,
  scrubSecrets,
  type LoggerSettings,
} from './logger.ts'
import { withLogContext } from './log-context.ts'
import { capture } from './test-capture.ts'

const SECRET = 's3cr"et\\value-9f2c'
const ESCAPED = JSON.stringify(SECRET).slice(1, -1)

function settings(overrides: Partial<LoggerSettings> = {}): LoggerSettings {
  return {
    level: 'info',
    nodeEnv: 'test',
    secrets: { FAKE_SECRET: SECRET },
    ...overrides,
  }
}

function expectRedacted(output: string) {
  expect(output).not.toContain(SECRET)
  expect(output).not.toContain(ESCAPED)
  expect(output).toContain('[REDACTED]')
}

describe('secret redaction', () => {
  test('redacts a secret logged as its config field', () => {
    const out = capture()
    createLogger(settings(), out.stream).info({ FAKE_SECRET: SECRET }, 'x')
    expectRedacted(out.text())
    expect(out.lines()[0]).toHaveProperty('FAKE_SECRET', '[REDACTED]')
  })

  test('redacts a secret logged under a renamed field', () => {
    const out = capture()
    createLogger(settings(), out.stream).info({ apiKey: SECRET }, 'x')
    expectRedacted(out.text())
  })

  test('redacts a secret in a nested header', () => {
    const out = capture()
    createLogger(settings(), out.stream).info(
      { req: { headers: { 'x-api-key': SECRET } } },
      'x',
    )
    expectRedacted(out.text())
  })

  test('redacts a secret inside the message', () => {
    const out = capture()
    createLogger(settings(), out.stream).info(`token ${SECRET} used`)
    expectRedacted(out.text())
  })

  test('redacts a secret in an Error message and stack', () => {
    const out = capture()
    const log = createLogger(settings(), out.stream)
    const err = new Error(`postgres://u:${SECRET}@db/x`)
    log.error(err)
    log.error({ err }, 'failed')
    expectRedacted(out.text())
    const [positional, field] = out.lines()
    expect(positional).toHaveProperty(
      'err.message',
      'postgres://u:[REDACTED]@db/x',
    )
    expect(positional).toHaveProperty(
      'err.stack',
      expect.stringContaining('[REDACTED]'),
    )
    expect(field).toHaveProperty(
      'err.stack',
      expect.stringContaining('[REDACTED]'),
    )
  })

  test('redacts a secret in a child logger binding', () => {
    const out = capture()
    createLogger(settings(), out.stream).child({ k: SECRET }).info('x')
    expectRedacted(out.text())
  })

  test('redacts a secret in pretty output', () => {
    const out = capture()
    createLogger(settings({ nodeEnv: 'development' }), out.stream).error(
      new Error(SECRET),
    )
    const text = out.text()
    expect(text.startsWith('{')).toBe(false)
    expectRedacted(text)
  })

  test('redacts the JSON-escaped form of a secret', () => {
    const out = capture()
    createLogger(settings(), out.stream).info({ note: SECRET }, 'x')
    expect(out.text()).not.toContain(ESCAPED)
    expect(out.lines()[0]).toHaveProperty('note', '[REDACTED]')
  })

  test('redacts the longest secret first', () => {
    const out = capture()
    const log = createLogger(
      settings({ secrets: { SHORT: 'abc123', LONG: 'abc123xyz' } }),
      out.stream,
    )
    log.info({ v: 'abc123xyz' }, 'x')
    expect(out.lines()[0]).toHaveProperty('v', '[REDACTED]')
  })

  test('redacts every secret in one pass, even one inside [REDACTED]', () => {
    const out = capture()
    const log = createLogger(
      settings({ secrets: { LONG: 'abc123', SHORT: 'RED' } }),
      out.stream,
    )
    log.info({ v: 'abc123 RED' }, 'x')
    expect(out.lines()[0]).toHaveProperty('v', '[REDACTED] [REDACTED]')
  })

  test('redacts the URL-encoded form of a secret', () => {
    const out = capture()
    createLogger(settings(), out.stream).info(
      { url: `postgres://u:${encodeURIComponent(SECRET)}@db/x` },
      'x',
    )
    expect(out.text()).not.toContain(encodeURIComponent(SECRET))
    expect(out.lines()[0]).toHaveProperty('url', 'postgres://u:[REDACTED]@db/x')
  })

  test('redacts its config field even when the value is not the secret', () => {
    const out = capture()
    createLogger(settings(), out.stream).info(
      { FAKE_SECRET: 'partial-1', headers: { FAKE_SECRET: 'partial-2' } },
      'x',
    )
    expect(out.text()).not.toContain('partial-')
    expect(out.lines()[0]).toMatchObject({
      FAKE_SECRET: '[REDACTED]',
      headers: { FAKE_SECRET: '[REDACTED]' },
    })
  })

  test('writes plain pino JSON when there are no secrets', () => {
    const out = capture()
    createLogger(settings({ secrets: {} }), out.stream).info(
      { v: '[REDACTED] abc' },
      'x',
    )
    expect(out.lines()[0]).toMatchObject({ v: '[REDACTED] abc', msg: 'x' })
  })

  test('skips secrets that are unset or empty', () => {
    const out = capture()
    const log = createLogger(
      settings({ secrets: { UNSET: undefined, EMPTY: '' } }),
      out.stream,
    )
    log.info({ v: 'plain value' }, 'hello')
    expect(out.lines()[0]).toMatchObject({ v: 'plain value', msg: 'hello' })
    expect(out.text()).not.toContain('[REDACTED]')
  })

  test('scrubSecrets leaves a line without secrets unchanged', () => {
    const line = '{"msg":"nothing here"}\n'
    expect(scrubSecrets([SECRET, undefined, ''])?.(line)).toBe(line)
  })

  test('scrubSecrets returns no scrubber when every secret is unset', () => {
    expect(scrubSecrets([undefined, ''])).toBeUndefined()
  })

  test('redacts a secret end to end: parseConfig → loggerSettings → createLogger', () => {
    const testSchema = configSchema.extend({ FAKE_SECRET: z.string().min(1) })
    const config = parseConfig(testSchema, {
      NODE_ENV: 'test',
      HTTP_CONTACT: 'dev@example.com',
      FAKE_SECRET: SECRET,
    })
    const out = capture()
    createLogger(loggerSettings(config, ['FAKE_SECRET']), out.stream).info(
      { apiKey: config.FAKE_SECRET },
      'x',
    )
    expectRedacted(out.text())
  })

  test('DATABASE_URL inside a logged error is redacted', () => {
    const url = 'postgres://poe2:pw-db-31@db.example:5432/poe2_dev'
    const out = capture()
    const log = createLogger(
      loggerSettings(
        loadConfig({
          NODE_ENV: 'test',
          HTTP_CONTACT: 'dev@example.com',
          DATABASE_URL: url,
        }),
      ),
      out.stream,
    )
    log.error({ err: new Error(`connect failed: ${url}`) }, 'db down')
    expect(out.text()).not.toContain(url)
    expect(out.lines()[0]).toHaveProperty(
      'err.message',
      'connect failed: [REDACTED]',
    )
  })

  test.each(secretKeys)('scrubEnvSecrets redacts %s by value', key => {
    const url = `postgres://u:pw-${key}@h/db`
    const text = scrubEnvSecrets({ [key]: url }, `failed: ${url}`)
    expect(text).toBe('failed: [REDACTED]')
  })

  const secretValues = {
    DATABASE_URL: 'postgres://u:pw-live-7c1d@h:5432/db',
    TEST_DATABASE_URL: 'postgres://u:pw-test-4e8a@h:5432/db_test',
    SERVER_TOKEN: 'tok-9f2c6b1e0d4a8f3c7e5b2a9d6c1f0e8b',
    OPENROUTER_API_KEY: 'sk-or-v1-4c8e0a2b6d9f1357ace8',
    GOOGLE_CLIENT_SECRET: 'gcs-2b6d9f1357ace84c8e0a',
    AUTH_SECRET: 'as-9f1357ace84c8e0a2b6d9f1357ace84c',
  } satisfies Record<(typeof secretKeys)[number], string>

  test.each(Object.keys(secretValues) as (keyof typeof secretValues)[])(
    'a logger built from loadConfig redacts %s wherever it leaks',
    key => {
      const value = secretValues[key]
      const config = loadConfig({
        NODE_ENV: 'test',
        HTTP_CONTACT: 'dev@example.com',
        [key]: value,
      })
      const out = capture()
      const log = createLogger(loggerSettings(config), out.stream)
      log.info({ renamed: value }, 'field')
      log.error({ err: new Error(`failed with ${value}`) }, 'error')
      log.info({ headers: { authorization: `Bearer ${value}` } }, 'header')
      expect(out.lines()).toHaveLength(3)
      expect(out.text()).not.toContain(value)
    },
  )

  test('scrubEnvSecrets leaves text alone when no secret is set', () => {
    expect(scrubEnvSecrets({}, 'plain')).toBe('plain')
  })

  test('loggerSettings defaults to secretKeys', () => {
    const config = loadConfig({
      LOG_LEVEL: 'warn',
      NODE_ENV: 'test',
      HTTP_CONTACT: 'dev@example.com',
    })
    expect(loggerSettings(config)).toEqual({
      level: 'warn',
      nodeEnv: 'test',
      secrets: Object.fromEntries(secretKeys.map(key => [key, config[key]])),
    })
  })
})

describe('output format', () => {
  test('writes one JSON object per line in production and test', () => {
    for (const nodeEnv of ['production', 'test'] as const) {
      const out = capture()
      const log = createLogger(settings({ nodeEnv, secrets: {} }), out.stream)
      log.info('one')
      log.warn('two')
      const lines = out.lines()
      expect(lines).toHaveLength(2)
      for (const line of lines) {
        expect(line).toHaveProperty('level')
        expect(line).toHaveProperty('time')
        expect(line).toHaveProperty('msg')
      }
    }
  })

  test('respects LOG_LEVEL', () => {
    const out = capture()
    const log = createLogger(settings({ level: 'warn' }), out.stream)
    log.info('hidden')
    log.warn('shown')
    expect(out.lines().map(line => line.msg)).toEqual(['shown'])
  })

  test('writes pretty, non-JSON output when NODE_ENV is development', () => {
    const out = capture()
    createLogger(
      settings({ nodeEnv: 'development', secrets: {} }),
      out.stream,
    ).info('hello')
    const text = out.text()
    expect(text).toContain('hello')
    expect(text.startsWith('{')).toBe(false)
    expect(() => JSON.parse(text) as unknown).toThrow()
  })
})

describe('log context', () => {
  test('fields of one line do not leak into the next line of the same context', () => {
    const out = capture()
    const log = createLogger(settings({ secrets: {} }), out.stream)
    withLogContext({ requestId: 'r-1' }, () => {
      log.info({ leaked: 'first-line-only' }, 'one')
      log.info('two')
    })
    const [one, two] = out.lines()
    expect(one).toMatchObject({ requestId: 'r-1', leaked: 'first-line-only' })
    expect(two).toMatchObject({ requestId: 'r-1', msg: 'two' })
    expect(two).not.toHaveProperty('leaked')
  })
})

describe('destination', () => {
  const loggerUrl = pathToFileURL(join(import.meta.dirname, 'logger.ts')).href

  function logFrom(destination: string, nodeEnv = 'test') {
    const script = [
      `import { createLogger } from ${JSON.stringify(loggerUrl)}`,
      `const settings = { level: 'info', nodeEnv: '${nodeEnv}', secrets: {} }`,
      `createLogger(settings${destination}).info('hello-fd')`,
    ].join('\n')
    return spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 20_000,
    })
  }

  test('writes to stdout by default', () => {
    const result = logFrom('')
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toMatchObject({ msg: 'hello-fd' })
  })

  test.each([['test'], ['development']])(
    'writes to stderr only when given fd 2 (%s)',
    nodeEnv => {
      const result = logFrom(', 2', nodeEnv)
      expect(result.status).toBe(0)
      expect(result.stdout).toBe('')
      expect(result.stderr).toContain('hello-fd')
    },
  )
})

describe('database errors in logs', () => {
  const PRIVATE = 'my private message text'
  const ROW = `Key (id)=(${PRIVATE}) is not present`

  function dbError(): Error {
    const cause = Object.assign(new Error('insert or update violates fk'), {
      code: '23503',
      detail: ROW,
      where: `COPY ${PRIVATE}`,
    })
    return Object.assign(
      new Error(
        `Failed query: insert into messages (text) values ($1)\nparams: ${PRIVATE}`,
        { cause },
      ),
      {
        name: 'DrizzleQueryError',
        query: 'insert into messages (text) values ($1)',
        params: [PRIVATE],
      },
    )
  }

  test('an err field keeps its name and code but drops the query params and row detail', () => {
    const out = capture()
    createLogger(settings(), out.stream).error({ err: dbError() }, 'failed')
    expect(out.text()).not.toContain(PRIVATE)
    const [line] = out.lines() as { err: Record<string, unknown> }[]
    expect(line?.err.name).toBe('DrizzleQueryError')
    expect(String(line?.err.message)).toContain('Failed query')
    expect(line?.err).not.toHaveProperty('params')
    expect(line?.err).not.toHaveProperty('query')
  })

  test('an ordinary error is logged unchanged', () => {
    const out = capture()
    createLogger(settings(), out.stream).error(
      { err: new Error('plain failure') },
      'x',
    )
    expect(out.text()).toContain('plain failure')
  })
})
