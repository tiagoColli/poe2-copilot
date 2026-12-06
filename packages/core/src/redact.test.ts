import { describe, expect, test } from 'vitest'
import { secretKeys } from './config.ts'
import { createRedactor, PROTECT_WINDOW } from './redact.ts'

const secretValues: Record<string, string> = {
  DATABASE_URL: 'postgres://poe2:pw-db-7c1e9a@db.internal:5432/poe2_dev',
  TEST_DATABASE_URL: 'postgres://poe2:pw-test-41bd02@db.internal:5432/x_test',
  FAKE_API_KEY: 'fk_live_s3cr"et\\value-9f2c',
}

function secretFor(key: string): string {
  return secretValues[key] ?? `value-of-${key}-5b7e1d2f`
}

const keys = [...secretKeys, 'FAKE_API_KEY']
const secrets = Object.fromEntries(keys.map(key => [key, secretFor(key)]))

function words(count: number, seed = 7): string {
  const vocabulary = [
    'exile',
    'waystone',
    'ritual',
    'breach',
    'tablet',
    'atlas',
    'boss',
    'league',
    'currency',
    'divine',
    'chaos',
    'exalted',
    'socket',
    'rune',
    'charm',
    'flask',
  ]
  let state = seed
  const out: string[] = []
  for (let i = 0; i < count; i++) {
    state = (state * 1103515245 + 12345) % 2147483648
    out.push(
      `${vocabulary[state % vocabulary.length] ?? ''}${String(state % 97)}`,
    )
  }
  return out.join(' ')
}

describe('secret values', () => {
  test.each(keys)(
    'scrubs the value of %s from a renamed field, a URL query and an error message',
    key => {
      const secret = secretFor(key)
      const r = createRedactor(secrets)

      const value = JSON.stringify(
        r.value({ db: secret, nested: { note: `uses ${secret}` } }),
      )
      const url = r.text(
        `GET https://h.test/a?dsn=${encodeURIComponent(secret)} and ${secret}`,
      )
      const error = JSON.stringify(
        r.error(new Error(`connect to ${secret} failed`)),
      )

      for (const out of [value, url, error]) {
        expect(out).not.toContain(secret)
        expect(out).not.toContain(encodeURIComponent(secret))
        expect(out).toContain('[REDACTED]')
      }
    },
  )

  test('a renamed field holding a secret is redacted', () => {
    const r = createRedactor(secrets)
    expect(r.value({ db: secretFor('DATABASE_URL') })).toEqual({
      db: '[REDACTED]',
    })
  })

  test('a field named after a secret key is redacted in any case', () => {
    const r = createRedactor(secrets)
    expect(r.value({ DATABASE_URL: 'x' })).toEqual({
      DATABASE_URL: '[REDACTED]',
    })
    expect(r.value({ database_url: 'x' })).toEqual({
      database_url: '[REDACTED]',
    })
  })

  test('fixed sensitive key names are redacted at any depth', () => {
    const r = createRedactor({})
    expect(
      r.value({
        nested: [{ apiKey: 'x', Password: 'y', authorization: 'z', ok: 1 }],
      }),
    ).toEqual({
      nested: [
        {
          apiKey: '[REDACTED]',
          Password: '[REDACTED]',
          authorization: '[REDACTED]',
          ok: 1,
        },
      ],
    })
  })

  test('scrubs every query value of a URL inside text', () => {
    const r = createRedactor({})
    expect(r.text('GET https://h.test/a?key=s3cr3t&b=1')).toBe(
      'GET https://h.test/a?key=[REDACTED]&b=[REDACTED]',
    )
  })

  test('scrubs a secret from an error message', () => {
    const r = createRedactor(secrets)
    const secret = secretFor('DATABASE_URL')
    expect(r.error(new Error(`connect to ${secret} failed`))).toEqual({
      name: 'Error',
      message: 'connect to [REDACTED] failed',
    })
  })

  test('scrubs the JSON-escaped and URI-encoded forms of a secret', () => {
    const r = createRedactor(secrets)
    const secret = secretFor('FAKE_API_KEY')
    const escaped = JSON.stringify(secret).slice(1, -1)
    const encoded = encodeURIComponent(secret)

    const out = r.text(`{"v":"${escaped}"} then ${encoded}`)

    expect(out).not.toContain(escaped)
    expect(out).not.toContain(encoded)
    expect(out).toBe('{"v":"[REDACTED]"} then [REDACTED]')
  })

  test('scrubs before it cuts, so a cut cannot keep part of a secret', () => {
    const r = createRedactor(secrets)
    const secret = secretFor('DATABASE_URL')
    const text = `${'a'.repeat(2040)}${secret}${'b'.repeat(5000 - 2040 - secret.length)}`

    const out = r.text(text)

    expect(out).not.toContain(secret.slice(0, 8))
    expect(out).toBe(`${'a'.repeat(2040)}[REDACTE…[cut]`)
  })

  test('no secrets configured still applies the URL and key rules', () => {
    const r = createRedactor({ A_KEY: undefined, B_KEY: '' })
    expect(r.text('see http://h.test/x?q=1')).toBe(
      'see http://h.test/x?q=[REDACTED]',
    )
    expect(r.value({ a_key: 'x', b: 'kept' })).toEqual({
      a_key: '[REDACTED]',
      b: 'kept',
    })
  })

  test('secrets sharing a prefix leave no tail of the longest', () => {
    const r = createRedactor({
      S1: 'abcdefghijkl',
      S2: 'abcdefghijklm',
      S3: 'abcdefghijklmn',
    })
    expect(r.text('x abcdefghijklmn y')).toBe('x [REDACTED] y')
  })

  test('scrubs the query of a URL on this machine', () => {
    const r = createRedactor({})
    expect(r.text('http://localhost:5432/x?password=p')).toBe(
      'http://localhost:5432/x?password=[REDACTED]',
    )
  })

  test('scrubs a URL inside a JSON string inside a value', () => {
    const r = createRedactor({})
    const out = r.value({
      body: JSON.stringify({ u: 'https://h.test/a?token=abc123' }),
    }) as { body: string }
    expect(out.body).toBe('{"u":"https://h.test/a?token=[REDACTED]"}')
  })

  test('keeps a raw hash and a version label', () => {
    const r = createRedactor(secrets)
    const hash = 'a'.repeat(32) + '0123456789abcdef0123456789abcdef'
    expect(r.value({ rawHash: hash, sourceVersion: '0.3.1' })).toEqual({
      rawHash: hash,
      sourceVersion: '0.3.1',
    })
  })
})

describe('value shape', () => {
  test('a cycle becomes [Circular]', () => {
    const r = createRedactor({})
    const a: Record<string, unknown> = { n: 1 }
    a.self = a
    a.list = [a]
    expect(r.value(a)).toEqual({
      n: 1,
      self: '[Circular]',
      list: ['[Circular]'],
    })
  })

  test('a shared object that is not a cycle is kept twice', () => {
    const r = createRedactor({})
    const shared = { k: 1 }
    expect(r.value({ a: shared, b: shared })).toEqual({
      a: { k: 1 },
      b: { k: 1 },
    })
  })

  test('nesting past depth 8 becomes [Deep]', () => {
    const r = createRedactor({})
    let nine: unknown = {}
    for (let i = 0; i < 8; i++) nine = { a: nine }
    let eight: unknown = { leaf: 1 }
    for (let i = 0; i < 7; i++) eight = { a: eight }

    expect(JSON.stringify(r.value(nine))).toBe(
      `${'{"a":'.repeat(8)}"[Deep]"${'}'.repeat(8)}`,
    )
    expect(JSON.stringify(r.value(eight))).toBe(
      `${'{"a":'.repeat(7)}{"leaf":1}${'}'.repeat(7)}`,
    )
  })

  test('dates, bigints, undefined and functions become JSON', () => {
    const r = createRedactor({})
    expect(
      r.value({
        d: new Date('2026-01-02T03:04:05.000Z'),
        b: 10n,
        u: undefined,
        f: () => 1,
        s: Symbol('x'),
        list: [undefined, 1],
        nan: Number.NaN,
      }),
    ).toEqual({
      d: '2026-01-02T03:04:05.000Z',
      b: '10',
      list: [null, 1],
      nan: null,
    })
  })

  test('an Error inside a value takes the error shape', () => {
    const r = createRedactor({})
    expect(r.value({ err: new TypeError('bad') })).toEqual({
      err: { name: 'TypeError', message: 'bad' },
    })
  })

  test('a value over 8 KB serialized becomes a truncation marker', () => {
    const r = createRedactor({})
    const value = Array.from({ length: 5 }, () => 'x'.repeat(1840))
    expect(JSON.stringify(value)).toHaveLength(9216)

    expect(r.value(value)).toEqual({ truncated: true, bytes: 9216 })
    expect(r.value(value.slice(0, 4))).toEqual(value.slice(0, 4))
  })

  test('a long string is cut to 2,048 characters', () => {
    const r = createRedactor({})
    const out = r.text('z'.repeat(3000))
    expect(out).toBe(`${'z'.repeat(2048)}…[cut]`)
    expect(r.text('z'.repeat(2048))).toBe('z'.repeat(2048))
  })
})

describe('errors', () => {
  test('a thrown string becomes a NonError', () => {
    const r = createRedactor({})
    expect(r.error('boom')).toEqual({ name: 'NonError', message: 'boom' })
  })

  test('a thrown object without a prototype does not throw', () => {
    const r = createRedactor({})
    expect(r.error(Object.create(null))).toEqual({
      name: 'NonError',
      message: '[object Object]',
    })
  })

  test('keeps the code and drops the cause and the stack', () => {
    const secret = secretFor('DATABASE_URL')
    const r = createRedactor(secrets)
    const error = Object.assign(
      new Error('boom', { cause: new Error(secret) }),
      { code: 'E_X' },
    )
    error.stack = `Error: boom\n    at ${secret}`

    expect(r.error(error)).toEqual({
      name: 'Error',
      code: 'E_X',
      message: 'boom',
    })
  })
})

describe('protected text', () => {
  test('a protected text and any 32-char fragment of it are scrubbed from params, event data and an error', () => {
    const transcript = words(400)
    const run = createRedactor(secrets).forRun()
    run.protect(transcript)
    const fragment = transcript.slice(101, 101 + PROTECT_WINDOW)

    const params = JSON.stringify(run.value({ text: transcript }))
    const data = JSON.stringify(
      run.value({ note: `parsed |${fragment}| then stopped` }),
    )
    const error = JSON.stringify(
      run.error(new Error(`unexpected token in |${fragment}|`)),
    )

    expect(params).toBe('{"text":"[REDACTED]"}')
    expect(data).toBe('{"note":"parsed |[REDACTED]| then stopped"}')
    expect(error).toBe(
      '{"name":"Error","message":"unexpected token in |[REDACTED]|"}',
    )
  })

  test('the whole protected text becomes one [REDACTED]', () => {
    const transcript = words(50)
    const run = createRedactor({}).forRun()
    run.protect(transcript)
    expect(run.text(`<<${transcript}>>`)).toBe('<<[REDACTED]>>')
  })

  test('an unpunctuated slice inside a sentence is scrubbed and the sentence kept', () => {
    const transcript = words(400)
    const run = createRedactor({}).forRun()
    run.protect(transcript)
    const slice = transcript.slice(500, 700)

    expect(run.text(`ERROR parse failed near "${slice}" at line 4`)).toBe(
      'ERROR parse failed near "[REDACTED]" at line 4',
    )
  })

  test('a fragment shorter than the window is not caught', () => {
    const transcript = words(400)
    const run = createRedactor({}).forRun()
    run.protect(transcript)
    const short = transcript.slice(101, 101 + PROTECT_WINDOW - 1)

    expect(run.text(`|${short}|`)).toBe(`|${short}|`)
  })

  test('text scrubbed before protect is called is left as it was', () => {
    const transcript = words(50)
    const run = createRedactor({}).forRun()
    const before = run.text(transcript)
    run.protect(transcript)

    expect(before).toBe(transcript)
    expect(run.text(transcript)).toBe('[REDACTED]')
  })

  test('a protected text in one run scope is not scrubbed from another', () => {
    const transcript = words(50)
    const r = createRedactor({})
    const a = r.forRun()
    const b = r.forRun()
    a.protect(transcript)

    expect(a.text(transcript)).toBe('[REDACTED]')
    expect(b.text(transcript)).toBe(transcript)
    expect(r.text(transcript)).toBe(transcript)
  })

  test('a 60 KB protected text is matched without a regex limit and fast', () => {
    const transcript = words(8000)
    expect(transcript.length).toBeGreaterThan(60_000)
    const run = createRedactor(secrets).forRun()
    run.protect(transcript)
    const slice = transcript.slice(30_000, 32_000)
    const big = `${'q'.repeat(50_000)}|${transcript.slice(0, 50_000)}`

    let started = performance.now()
    const sliceOut = run.text(`|${slice}|`)
    const sliceMs = performance.now() - started
    started = performance.now()
    run.text(big)
    const bigMs = performance.now() - started

    expect(sliceOut).toBe('|[REDACTED]|')
    expect(sliceMs).toBeLessThan(50)
    expect(bigMs).toBeLessThan(50)
  })

  test('a protected text under the window is matched whole', () => {
    const run = createRedactor({}).forRun()
    run.protect('short one')
    run.protect('')
    expect(run.text('a short one b, short one')).toBe(
      'a [REDACTED] b, [REDACTED]',
    )
    expect(run.text('abc')).toBe('abc')
  })

  test('secrets are still scrubbed in a run scope', () => {
    const secret = secretFor('DATABASE_URL')
    const run = createRedactor(secrets).forRun()
    expect(run.text(`x ${secret}`)).toBe('x [REDACTED]')
  })
})
