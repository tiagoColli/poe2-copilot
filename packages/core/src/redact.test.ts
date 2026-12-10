import { Buffer } from 'node:buffer'
import { describe, expect, test } from 'vitest'
import { secretKeys } from './config.ts'
import { createRedactor } from './redact.ts'

const secretValues: Record<string, string> = {
  DATABASE_URL: 'postgres://poe2:pw-db-7c1e9a@db.internal:5432/poe2_dev',
  TEST_DATABASE_URL: 'postgres://poe2:pw-test-41bd02@db.internal:5432/x_test',
  FAKE_API_KEY: 'fk_live_s3cr"et\\value-9f2c',
  SERVER_TOKEN: 'sv-3f9a1c7e5b2d4086a1e9c3b7d5f20481',
  OPENROUTER_API_KEY: 'sk-or-v1-9d2e4b6f8a0c1357bd9e',
  GOOGLE_CLIENT_SECRET: 'gcs-6e2a9c4f1b7d3085e1a9',
  AUTH_SECRET: 'as-7f3b1d5e9a2c4608f1d3b5a7c9e2d4f6',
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

  test.each(keys)(
    'a field named after %s is redacted in any case and spelling',
    key => {
      const r = createRedactor(secrets)
      const camel = key
        .toLowerCase()
        .replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
      expect(
        r.value({ [key]: 'x', [key.toLowerCase()]: 'y', [camel]: 'z', ok: 1 }),
      ).toEqual({
        [key]: '[REDACTED]',
        [key.toLowerCase()]: '[REDACTED]',
        [camel]: '[REDACTED]',
        ok: 1,
      })
    },
  )

  test.each([
    'password',
    'Password',
    'passwd',
    'secret',
    'client_secret',
    'clientSecret',
    'token',
    'accessToken',
    'access_token',
    'refreshToken',
    'apikey',
    'apiKey',
    'api_key',
    'x-api-key',
    'ANTHROPIC_API_KEY',
    'authorization',
    'Proxy-Authorization',
    'cookie',
    'Set-Cookie',
    'private_key',
    'privateKey',
    'credentials',
    'sessionId',
  ])('a field named %s is redacted at any depth', name => {
    const r = createRedactor({})
    expect(r.value({ nested: [{ [name]: 'v4lue', ok: 1 }] })).toEqual({
      nested: [{ [name]: '[REDACTED]', ok: 1 }],
    })
  })

  test.each([
    'accessTokens',
    'refresh_tokens',
    'authTokens',
    'secretTokens',
    'idTokens',
    'bearerTokens',
    'sessionTokenCount',
    'tokens',
    'usedTokens',
  ])(
    'a credential field named %s is redacted though it ends in tokens or tokencount',
    name => {
      const r = createRedactor({})
      expect(r.value({ [name]: ['t0ken-v4lue'] })).toEqual({
        [name]: '[REDACTED]',
      })
    },
  )

  test.each([
    'inputTokens',
    'outputTokens',
    'tokens',
    'max_tokens',
    'author',
    'cacheReadInputTokens',
    'cache_creation_input_tokens',
    'reasoningTokens',
    'completion_tokens',
    'prompt_tokens',
    'totalTokens',
    'outputTokenCount',
    'cached_tokens',
    'usedTokens',
    'remainingTokens',
    'audio_tokens',
    'ephemeral_5m_input_tokens',
    'candidatesTokenCount',
    'thoughtsTokenCount',
  ])('a count or plain field named %s is kept', name => {
    const r = createRedactor({})
    expect(r.value({ [name]: 12 })).toEqual({ [name]: 12 })
  })

  test.each(keys)('a value of %s used as an object key is scrubbed', key => {
    const secret = secretFor(key)
    const r = createRedactor(secrets)
    const out = JSON.stringify(
      r.value({ [secret]: 1, list: [{ [secret]: 2 }] }),
    )
    expect(out).not.toContain(secret)
    expect(out).toBe('{"[REDACTED]":1,"list":[{"[REDACTED]":2}]}')
  })

  test('scrubs every query value of a URL inside text', () => {
    const r = createRedactor({})
    expect(r.text('GET https://h.test/a?key=s3cr3t&b=1')).toBe(
      'GET https://h.test/a?key=[REDACTED]&b=[REDACTED]',
    )
  })

  test.each([
    [
      'see https://x.test/a?q=1), then',
      'see https://x.test/a?q=[REDACTED]), then',
    ],
    ['at https://y.test/b?c=2.', 'at https://y.test/b?c=[REDACTED].'],
    [
      '(https://y.test/b?c=2, https://y.test/b?d=3;',
      '(https://y.test/b?c=[REDACTED], https://y.test/b?d=[REDACTED];',
    ],
    [
      '[https://y.test/b?c=2]! {https://y.test/b?d=3}?',
      '[https://y.test/b?c=[REDACTED]]! {https://y.test/b?d=[REDACTED]}?',
    ],
    [
      'db postgres://u:pw@h.test/db?x=1:',
      'db postgres://h.test/db?x=[REDACTED]:',
    ],
    [
      '{"u":"https://z.test/p?k=v\\n"}',
      '{"u":"https://z.test/p?k=[REDACTED]\\n"}',
    ],
    [
      '{"u":"https://z.test/p?k=v\\t\\""}',
      '{"u":"https://z.test/p?k=[REDACTED]\\t\\""}',
    ],
    ['ipv6 http://[::1]:8080/a?k=v', 'ipv6 http://[::1]:8080/a?k=[REDACTED]'],
    ['at http://[::1]', 'at http://[::1]/'],
    [
      'wiki https://en.wikipedia.org/wiki/Foo_(bar).',
      'wiki https://en.wikipedia.org/wiki/Foo_(bar).',
    ],
    [
      'wiki https://en.wikipedia.org/wiki/Foo_(bar)',
      'wiki https://en.wikipedia.org/wiki/Foo_(bar)',
    ],
  ])(
    'trailing punctuation and JSON escapes stay outside a URL: %s',
    (input, expected) => {
      expect(createRedactor({}).text(input)).toBe(expected)
    },
  )

  test.each([
    '{"u":"https://h.test/a?a=1\\u0026sig=s3cr3tv4lue"}',
    'https://z.test/p\\q?sig=s3cr3tv4lue',
    'https://z.test/p?a=1\\n\\u0026sig=s3cr3tv4lue',
  ])('a backslash inside a URL does not end it: %s', input => {
    const out = createRedactor({}).text(input)
    expect(out).not.toContain('s3cr3tv4lue')
    expect(out).toContain('[REDACTED]')
  })

  test('a URL with a long run of closing brackets is scrubbed in linear time', () => {
    const r = createRedactor({})
    const started = performance.now()
    const out = r.text(`https://h.test/a?q=${')'.repeat(50_000)}x`)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(out).toBe('https://h.test/a?q=[REDACTED]')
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

  test.each([
    [
      'postgres://u:pw-9@db.test:5432/app?sslmode=require',
      'postgres://db.test:5432/app?sslmode=[REDACTED]',
    ],
    ['redis://:pw-9@cache.test/0', 'redis://cache.test/0'],
    ['wss://u:pw-9@h.test/ws?t=pw-9', 'wss://h.test/ws?t=[REDACTED]'],
    ['HTTPS://u:pw-9@h.test/a?k=pw-9', 'https://h.test/a?k=[REDACTED]'],
    ['amqp://u:pw-9@mq.test', 'amqp://mq.test'],
  ])('scrubs userinfo and query of %s in text', (url, scrubbed) => {
    const r = createRedactor({})
    const out = r.text(`connect ${url} failed`)
    expect(out).not.toContain('pw-9')
    expect(out).toBe(`connect ${scrubbed} failed`)
  })

  test('scrubs a URL object in a value', () => {
    const r = createRedactor({})
    expect(
      r.value({ u: new URL('postgres://u:pw-9@db.test/app?password=pw-9') }),
    ).toEqual({ u: 'postgres://db.test/app?password=[REDACTED]' })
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
      message: '{}',
    })
  })

  test('a thrown object becomes its redacted JSON', () => {
    const r = createRedactor({})
    expect(r.error({ status: 500, token: 't' })).toEqual({
      name: 'NonError',
      message: '{"status":500,"token":"[REDACTED]"}',
    })
  })

  test.each(keys)(
    'scrubs %s from a thrown string, a thrown object, an error name and code',
    key => {
      const secret = secretFor(key)
      const r = createRedactor(secrets)
      const named = Object.assign(new Error('boom'), {
        name: `Err ${secret}`,
        code: `C ${secret}`,
      })

      const outs = [
        r.error(`connect ${secret} failed`),
        r.error({ dsn: secret }),
        r.error(named),
      ].map(out => JSON.stringify(out))

      for (const out of outs) {
        expect(out).not.toContain(secret)
        expect(out).toContain('[REDACTED]')
      }
      expect(r.error(named)).toEqual({
        name: 'Err [REDACTED]',
        code: 'C [REDACTED]',
        message: 'boom',
      })
    },
  )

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
    const fragment = transcript.slice(101, 133)
    expect(fragment).toHaveLength(32)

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
    const short = transcript.slice(101, 132)
    expect(short).toHaveLength(31)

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

  test('a 60 KB protected text is matched without a regex limit', () => {
    const transcript = words(8000)
    expect(transcript.length).toBeGreaterThan(60_000)
    const run = createRedactor(secrets).forRun()
    run.protect(transcript)
    const slice = transcript.slice(30_000, 32_000)
    const big = `${transcript.slice(0, 50_000)}|${'q'.repeat(50_000)}`

    const started = performance.now()
    const sliceOut = run.text(`|${slice}|`)
    const bigOut = run.text(big)
    const ms = performance.now() - started

    expect(sliceOut).toBe('|[REDACTED]|')
    expect(bigOut).toBe(`[REDACTED]|${'q'.repeat(2037)}…[cut]`)
    expect(ms).toBeLessThan(2_000)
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

  test('a protected text under 8 characters is ignored', () => {
    const run = createRedactor({}).forRun()
    run.protect('a')
    run.protect('1234567')
    expect(run.text('a 1234567 b')).toBe('a 1234567 b')
  })

  test('the JSON-escaped form of a protected text is scrubbed too', () => {
    const lines = Array.from({ length: 40 }, (_, i) => words(4, i + 1))
    const transcript = lines.join('\n')
    const run = createRedactor({}).forRun()
    run.protect(transcript)
    const escaped = JSON.stringify(transcript).slice(1, -1)
    expect(escaped).toContain('\\n')

    expect(run.text(`body {"t":"${escaped}"}`)).toBe('body {"t":"[REDACTED]"}')
  })

  test('protect refuses more than 1,000 short texts or 2 M characters in one run', () => {
    const run = createRedactor({}).forRun()
    for (let i = 0; i < 1000; i++)
      run.protect(`short-${String(i).padStart(4, '0')}`)
    expect(() => {
      run.protect('short-1000')
    }).toThrow(RangeError)

    const big = createRedactor({}).forRun()
    big.protect('x'.repeat(1_000_000))
    big.protect('y'.repeat(1_000_000))
    expect(() => {
      big.protect('z'.repeat(1_000))
    }).toThrow(RangeError)
  })

  test('secrets are still scrubbed in a run scope', () => {
    const secret = secretFor('DATABASE_URL')
    const run = createRedactor(secrets).forRun()
    expect(run.text(`x ${secret}`)).toBe('x [REDACTED]')
  })
})

describe('output Postgres accepts', () => {
  test('a NUL character is replaced in text, keys and values', () => {
    const r = createRedactor({})
    expect(r.text('a\u0000b')).toBe('a\uFFFDb')
    expect(r.value({ 'k\u0000': 'v\u0000' })).toEqual({ 'k\uFFFD': 'v\uFFFD' })
    expect(r.error(new Error('bad \u0000 byte')).message).toBe(
      'bad \uFFFD byte',
    )
  })

  test('the cut never splits a surrogate pair', () => {
    const r = createRedactor({})
    const out = r.text(`${'a'.repeat(2047)}😀${'b'.repeat(10)}`)
    expect(out).toBe(`${'a'.repeat(2047)}…[cut]`)
    expect(out.isWellFormed()).toBe(true)
  })

  test('a lone surrogate, in input or left by a protected range, is replaced', () => {
    const r = createRedactor({})
    expect(r.text('x\uD83Dy')).toBe('x\uFFFDy')

    const transcript = words(20)
    const run = createRedactor({}).forRun()
    run.protect(`${transcript}\uD83D`)
    const out = run.text(`${transcript}\uD83D\uDE00!`)
    expect(out.isWellFormed()).toBe(true)
    expect(out).not.toContain(transcript.slice(0, 32))
  })
})

describe('never throws', () => {
  const hostile: [string, () => unknown][] = [
    [
      'a toJSON that returns itself',
      () => {
        const o = { toJSON: () => o }
        return o
      },
    ],
    [
      'a throwing toJSON',
      () => ({
        toJSON() {
          throw new Error('nope')
        },
      }),
    ],
    [
      'a throwing getter',
      () => ({
        ok: 1,
        get bad(): never {
          throw new Error('nope')
        },
      }),
    ],
    [
      'a revoked proxy',
      () => {
        const { proxy, revoke } = Proxy.revocable({}, {})
        revoke()
        return proxy
      },
    ],
  ]

  test.each(hostile)('value() of %s returns a value', (_, make) => {
    const r = createRedactor(secrets)
    expect(() => JSON.stringify(r.value({ v: make() }))).not.toThrow()
  })

  test.each(hostile)('error() of %s returns an error shape', (_, make) => {
    const r = createRedactor(secrets)
    const out = r.error(make())
    expect(out.name).toEqual(expect.any(String))
    expect(out.message).toEqual(expect.any(String))
  })

  test('a throwing getter keeps the other fields', () => {
    const r = createRedactor({})
    const o = {
      ok: 1,
      get bad(): never {
        throw new Error('nope')
      },
    }
    expect(r.value(o)).toEqual({ ok: 1, bad: '[unredactable]' })
  })

  test('an Error with a non-string name and message does not throw', () => {
    const r = createRedactor(secrets)
    const e = new Error('x')
    Object.assign(e, { name: 42, message: { m: secretFor('DATABASE_URL') } })
    const out = r.error(e)
    expect(JSON.stringify(out)).not.toContain(secretFor('DATABASE_URL'))
    expect(out.name).toBe('42')
  })

  test('text and protect called with a non-string do not throw', () => {
    const run = createRedactor({}).forRun()
    expect(() => {
      run.protect(undefined as unknown as string)
    }).not.toThrow()
    expect(run.text(7 as unknown as string)).toBe('7')
  })
})

describe('values that are not plain objects', () => {
  test('bytes become a size marker, not their contents', () => {
    const r = createRedactor({})
    const secret = 'pw-bytes-123'
    const out = r.value({
      buf: Buffer.from(secret),
      u8: new TextEncoder().encode(secret),
      ab: new TextEncoder().encode(secret).buffer,
    })
    expect(JSON.stringify(out)).not.toContain('112')
    expect(out).toEqual({
      buf: '[binary 12 bytes]',
      u8: '[binary 12 bytes]',
      ab: '[binary 12 bytes]',
    })
  })

  test('a Map, a Set and a boxed string keep their contents, redacted', () => {
    const r = createRedactor(secrets)
    const secret = secretFor('DATABASE_URL')
    expect(
      r.value({
        m: new Map<unknown, unknown>([
          ['a', 1],
          ['token', 'x'],
        ]),
        n: new Map<unknown, unknown>([[1, secret]]),
        s: new Set([1, secret]),
        b: Object(`see ${secret}`) as unknown,
      }),
    ).toEqual({
      m: { a: 1, token: '[REDACTED]' },
      n: [[1, '[REDACTED]']],
      s: [1, '[REDACTED]'],
      b: 'see [REDACTED]',
    })
  })

  test('a string key in a Map with mixed keys still gets the key-name rule', () => {
    const r = createRedactor({})
    expect(
      r.value(
        new Map<unknown, unknown>([
          ['password', 'p4ss'],
          [Object('secret') as unknown, 's3'],
          [1, 'one'],
          ['apiKey', { k: 'v' }],
          ['note', 'kept'],
        ]),
      ),
    ).toEqual([
      ['password', '[REDACTED]'],
      ['secret', '[REDACTED]'],
      [1, 'one'],
      ['apiKey', '[REDACTED]'],
      ['note', 'kept'],
    ])
  })

  test('a Map key keeps the key-name rule when scrubbing the key hides the name', () => {
    const secret = 'my-secret-pin-7c1e'
    const r = createRedactor({ PIN: secret })
    expect(
      r.value(
        new Map<unknown, unknown>([
          [1, 'x'],
          [secret, { pin: 1234 }],
          ['https://u:password@h.test/', 43],
        ]),
      ),
    ).toEqual([
      [1, 'x'],
      ['[REDACTED]', '[REDACTED]'],
      ['https://h.test/', '[REDACTED]'],
    ])
  })

  test('a token count of null or undefined is kept as it was', () => {
    const r = createRedactor({})
    expect(r.value({ inputTokens: null, outputTokens: undefined })).toEqual({
      inputTokens: null,
    })
  })

  test('a __proto__ key is kept as a field', () => {
    const r = createRedactor({})
    const input = JSON.parse('{"__proto__":{"x":1},"y":2}') as unknown
    expect(JSON.stringify(r.value(input))).toBe('{"__proto__":{"x":1},"y":2}')
  })
})
