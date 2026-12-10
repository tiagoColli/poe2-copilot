import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import {
  adminConfigSchema,
  chatSettingsSchema,
  jobSettingsSchema,
  ConfigError,
  configSchema,
  loadConfig,
  loadDatabaseConfig,
  parseConfig,
  rawStoreConfigSchema,
  requireConfigKeys,
  secretKeys,
} from './config.ts'
import { findRepoRoot } from './env-file.ts'

const CONTACT = { HTTP_CONTACT: 'dev@example.com' }

const DEFAULT_MODEL = 'anthropic/claude-haiku-5.5'
const MODEL_DEFAULTS = {
  MODEL_CHAT: DEFAULT_MODEL,
  MODEL_TITLE: DEFAULT_MODEL,
  MODEL_SUMMARY: DEFAULT_MODEL,
  MODEL_MEMORY: DEFAULT_MODEL,
  MODEL_REASONING_EFFORT: 'low',
  MODEL_MAX_OUTPUT_TOKENS: 4000,
}

const CHAT_DEFAULTS = {
  CHAT_TOOL_ROUNDS: 8,
  CHAT_MODEL_CALLS: 10,
  CHAT_TOOL_CONCURRENCY: 4,
  CHAT_TOOL_SHORT_TIMEOUT_MS: 10000,
  CHAT_TOOL_LONG_TIMEOUT_MS: 20000,
  CHAT_MODEL_CALL_TIMEOUT_MS: 60000,
  CHAT_TURN_TIMEOUT_MS: 120000,
  CHAT_TOOL_ATTEMPTS: 2,
  CHAT_TOOL_FAILURES: 3,
  CHAT_SPEND_CAP_DAILY_USD: 1,
  CHAT_SPEND_CAP_MONTHLY_USD: 10,
  CHAT_MESSAGES_PER_HOUR: 60,
  CHAT_PASTE_MAX_ITEM_CHARS: 8000,
  CHAT_PASTE_MAX_ITEMS: 5,
  CHAT_COMPACT_TOKENS: 40000,
  CHAT_COMPACT_TURNS: 20,
  CHAT_KEEP_TURNS: 6,
  CHAT_COMPACT_MIN_FOLD: 3,
  CHAT_SUMMARY_QUIET_MINUTES: 30,
  CHAT_SUMMARY_BATCH: 10,
  CHAT_RETENTION_DAYS: 30,
  CHAT_PURGE_GRACE_DAYS: 14,
  MEMORY_MAX_ENTRIES: 20,
  CHAT_SESSION_CONTEXT_CHARS: 3000,
  MEMORY_MAX_PROPOSALS: 5,
  MEMORY_REVIEWS_PER_USER_PER_DAY: 5,
}

function configError(fn: () => unknown): ConfigError {
  try {
    fn()
  } catch (error) {
    if (error instanceof ConfigError) return error
    throw error
  }
  throw new Error('expected a ConfigError')
}

describe('hosted settings', () => {
  const TOKEN = 'x'.repeat(32)

  test('HOSTED defaults to false and parses true and false', () => {
    expect(loadConfig(CONTACT).HOSTED).toBe(false)
    expect(loadConfig({ ...CONTACT, HOSTED: 'true' }).HOSTED).toBe(true)
    expect(loadConfig({ ...CONTACT, HOSTED: 'false' }).HOSTED).toBe(false)
  })

  test('HOSTED rejects a value that is not a boolean', () => {
    const error = configError(() =>
      loadConfig({ ...CONTACT, HOSTED: 'yes please' }),
    )
    expect(error.message).toContain('HOSTED')
  })

  test('SERVER_TOKEN accepts 32 or more URL-safe characters', () => {
    const hex = 'a1b2c3d4'.repeat(8)
    for (const token of [TOKEN, hex, 'A-z_9.~+/='.repeat(4)]) {
      expect(loadConfig({ ...CONTACT, SERVER_TOKEN: token }).SERVER_TOKEN).toBe(
        token,
      )
    }
  })

  test.each([
    ['too short', 'short'],
    ['31 characters', 'x'.repeat(31)],
    ['a space inside', `${'x'.repeat(16)} ${'x'.repeat(16)}`],
    ['a trailing newline', `${TOKEN}\n`],
    ['non-ASCII', `${TOKEN}é`],
  ])('SERVER_TOKEN refuses %s, without echoing the value', (_name, token) => {
    const error = configError(() =>
      loadConfig({ ...CONTACT, SERVER_TOKEN: token }),
    )
    expect(error.message).toContain('SERVER_TOKEN')
    expect(error.message).not.toContain(token)
  })
})

describe('LOCAL_USER_ID and LOCAL_USER_ROLE', () => {
  const ID = '0190f3a2-7c1e-7a2b-8f00-123456789abc'

  test('both are unset by default', () => {
    const config = loadConfig(CONTACT)
    expect(config.LOCAL_USER_ID).toBeUndefined()
    expect(config.LOCAL_USER_ROLE).toBeUndefined()
  })

  test('an empty LOCAL_USER_ID is unset, not an error', () => {
    expect(
      loadConfig({ ...CONTACT, LOCAL_USER_ID: '' }).LOCAL_USER_ID,
    ).toBeUndefined()
  })

  test('a uuid is the user id', () => {
    expect(loadConfig({ ...CONTACT, LOCAL_USER_ID: ID }).LOCAL_USER_ID).toBe(ID)
  })

  test('a LOCAL_USER_ID that is not a uuid is rejected, naming the key', () => {
    const error = configError(() =>
      loadConfig({ ...CONTACT, LOCAL_USER_ID: 'tiago' }),
    )
    expect(error.message).toMatch(/^ {2}LOCAL_USER_ID: /m)
  })

  test('LOCAL_USER_ROLE is admin or member and rejects anything else', () => {
    for (const role of ['admin', 'member']) {
      expect(
        loadConfig({ ...CONTACT, LOCAL_USER_ROLE: role }).LOCAL_USER_ROLE,
      ).toBe(role)
    }
    const error = configError(() =>
      loadConfig({ ...CONTACT, LOCAL_USER_ROLE: 'root' }),
    )
    expect(error.message).toMatch(/^ {2}LOCAL_USER_ROLE: /m)
  })
})

describe('model settings', () => {
  test('the model keys are optional and the key is secret', () => {
    const config = loadConfig(CONTACT)
    expect(config.OPENROUTER_API_KEY).toBeUndefined()
    expect(secretKeys).toContain('OPENROUTER_API_KEY')
    expect(config).toMatchObject(MODEL_DEFAULTS)
  })

  test('setting only MODEL_CHAT leaves the other purposes on the default model', () => {
    const config = loadConfig({ ...CONTACT, MODEL_CHAT: 'x/y' })
    expect(config.MODEL_CHAT).toBe('x/y')
    expect(config.MODEL_TITLE).toBe(DEFAULT_MODEL)
    expect(config.MODEL_SUMMARY).toBe(DEFAULT_MODEL)
    expect(config.MODEL_MEMORY).toBe(DEFAULT_MODEL)
  })

  test.each(['none', 'minimal', 'low', 'medium', 'high', 'xhigh'])(
    'MODEL_REASONING_EFFORT accepts %s',
    effort => {
      expect(
        loadConfig({ ...CONTACT, MODEL_REASONING_EFFORT: effort })
          .MODEL_REASONING_EFFORT,
      ).toBe(effort)
    },
  )

  test('MODEL_REASONING_EFFORT refuses max, naming the key', () => {
    const error = configError(() =>
      loadConfig({ ...CONTACT, MODEL_REASONING_EFFORT: 'max' }),
    )
    expect(error.message).toMatch(/^ {2}MODEL_REASONING_EFFORT: /m)
  })

  test.each(['0', '-1', '1.5', 'many'])(
    'MODEL_MAX_OUTPUT_TOKENS refuses %s',
    value => {
      const error = configError(() =>
        loadConfig({ ...CONTACT, MODEL_MAX_OUTPUT_TOKENS: value }),
      )
      expect(error.message).toMatch(/^ {2}MODEL_MAX_OUTPUT_TOKENS: /m)
    },
  )

  test('MODEL_MAX_OUTPUT_TOKENS reads a number', () => {
    expect(
      loadConfig({ ...CONTACT, MODEL_MAX_OUTPUT_TOKENS: '800' })
        .MODEL_MAX_OUTPUT_TOKENS,
    ).toBe(800)
  })

  test('an empty OPENROUTER_API_KEY is unset, and a key is not echoed by an error', () => {
    expect(
      loadConfig({ ...CONTACT, OPENROUTER_API_KEY: '' }).OPENROUTER_API_KEY,
    ).toBeUndefined()
    const error = configError(() =>
      loadConfig({
        ...CONTACT,
        OPENROUTER_API_KEY: 'sk-or-secret-77',
        MODEL_MAX_OUTPUT_TOKENS: '0',
      }),
    )
    expect(error.message).not.toContain('sk-or-secret-77')
  })

  test('any key shape is accepted', () => {
    expect(
      loadConfig({ ...CONTACT, OPENROUTER_API_KEY: 'whatever' })
        .OPENROUTER_API_KEY,
    ).toBe('whatever')
  })
})

describe('loadConfig', () => {
  test('returns typed defaults for an empty env', () => {
    const config = loadConfig(CONTACT)
    expect(config).toEqual({
      NODE_ENV: 'production',
      LOG_LEVEL: 'info',
      HTTP_PORT: 8787,
      ADMIN_PORT: 8788,
      CHAT_PORT: 8789,
      HTTP_CONTACT: 'dev@example.com',
      HTTP_MAX_WAIT_MS: 30000,
      JOBS_DISABLED_SCHEDULES: [],
      JOBS_DISABLED: [],
      RAW_STORE_PATH: 'data/raw',
      HOSTED: false,
      ...MODEL_DEFAULTS,
      ...CHAT_DEFAULTS,
    })
  })

  test('parses valid values from env', () => {
    expect(
      loadConfig({
        ...CONTACT,
        NODE_ENV: 'development',
        LOG_LEVEL: 'debug',
        HTTP_MAX_WAIT_MS: '5000',
      }),
    ).toEqual({
      NODE_ENV: 'development',
      LOG_LEVEL: 'debug',
      HTTP_PORT: 8787,
      ADMIN_PORT: 8788,
      CHAT_PORT: 8789,
      HTTP_CONTACT: 'dev@example.com',
      HTTP_MAX_WAIT_MS: 5000,
      JOBS_DISABLED_SCHEDULES: [],
      JOBS_DISABLED: [],
      RAW_STORE_PATH: 'data/raw',
      HOSTED: false,
      ...MODEL_DEFAULTS,
      ...CHAT_DEFAULTS,
    })
  })

  test('reports every invalid variable in one ConfigError', () => {
    const error = configError(() =>
      loadConfig({ LOG_LEVEL: 'bogus-x1', NODE_ENV: 'staging-y2' }),
    )
    expect(error.name).toBe('ConfigError')
    expect(error.message).toMatch(/^Invalid configuration:\n/)
    expect(error.message).toMatch(/^ {2}LOG_LEVEL: /m)
    expect(error.message).toMatch(/^ {2}NODE_ENV: /m)
  })

  test('never echoes the invalid value', () => {
    const error = configError(() =>
      loadConfig({ LOG_LEVEL: 'bogus-x1', NODE_ENV: 'staging-y2' }),
    )
    expect(error.message).not.toContain('bogus-x1')
    expect(error.message).not.toContain('staging-y2')
  })

  test('uses the default when a var is an empty string', () => {
    expect(loadConfig({ ...CONTACT, LOG_LEVEL: '' }).LOG_LEVEL).toBe('info')
  })

  test('drops keys the schema does not know', () => {
    expect(
      loadConfig({ ...CONTACT, PATH: '/x', HOME: '/y', LOG_LEVEL: 'debug' }),
    ).toEqual({
      NODE_ENV: 'production',
      LOG_LEVEL: 'debug',
      HTTP_PORT: 8787,
      ADMIN_PORT: 8788,
      CHAT_PORT: 8789,
      HTTP_CONTACT: 'dev@example.com',
      HTTP_MAX_WAIT_MS: 30000,
      JOBS_DISABLED_SCHEDULES: [],
      JOBS_DISABLED: [],
      RAW_STORE_PATH: 'data/raw',
      HOSTED: false,
      ...MODEL_DEFAULTS,
      ...CHAT_DEFAULTS,
    })
  })

  test('returns a frozen config', () => {
    const config = loadConfig(CONTACT) as { LOG_LEVEL: string }
    expect(() => {
      config.LOG_LEVEL = 'x'
    }).toThrow(TypeError)
  })
})

describe('database URLs', () => {
  test('accepts DATABASE_URL and TEST_DATABASE_URL as postgres URLs', () => {
    const config = loadConfig({
      ...CONTACT,
      DATABASE_URL: 'postgres://u:p@h:5432/db',
      TEST_DATABASE_URL: 'postgresql://h/db_test',
    })
    expect(config.DATABASE_URL).toBe('postgres://u:p@h:5432/db')
    expect(config.TEST_DATABASE_URL).toBe('postgresql://h/db_test')
  })

  test('leaves both URLs undefined when unset or empty', () => {
    const config = loadConfig({ ...CONTACT, DATABASE_URL: '' })
    expect(config.DATABASE_URL).toBeUndefined()
    expect(config.TEST_DATABASE_URL).toBeUndefined()
  })

  test.each([
    { key: 'DATABASE_URL', value: 'localhost:5432/db-x7' },
    { key: 'TEST_DATABASE_URL', value: 'mysql://u:pw-q4@h/db' },
    { key: 'DATABASE_URL', value: 'http://postgres.example/db' },
    { key: 'DATABASE_URL', value: 'xpostgres://h/db' },
    { key: 'DATABASE_URL', value: 'postgres://u:pw-q4@h:abc/db' },
  ])(
    'rejects $key that is not a postgres URL, without echoing it',
    ({ key, value }) => {
      const error = configError(() => loadConfig({ ...CONTACT, [key]: value }))
      expect(error.message).toContain(`  ${key}: must be a postgres:// URL`)
      expect(error.message).not.toContain(value)
      expect(error.message).not.toContain('pw-q4')
    },
  )

  test('the database config does not need HTTP_CONTACT', () => {
    expect(
      loadDatabaseConfig({ DATABASE_URL: 'postgres://u:p@h:5432/db' }),
    ).toEqual({
      NODE_ENV: 'production',
      LOG_LEVEL: 'info',
      DATABASE_URL: 'postgres://u:p@h:5432/db',
    })
    expect(() => loadConfig({})).toThrow(/HTTP_CONTACT/)
  })

  test('marks both URLs as secrets', () => {
    expect(secretKeys).toEqual([
      'DATABASE_URL',
      'TEST_DATABASE_URL',
      'SERVER_TOKEN',
      'OPENROUTER_API_KEY',
      'GOOGLE_CLIENT_SECRET',
      'AUTH_SECRET',
    ])
  })
})

const LOGIN = {
  GOOGLE_CLIENT_ID: 'client-id.apps.example',
  GOOGLE_CLIENT_SECRET: 'google-secret-5d1f',
  AUTH_SECRET: 'a'.repeat(32),
  PUBLIC_BASE_URL: 'https://chat.example',
  FIRST_ADMIN_EMAIL: 'owner@example.com',
}

describe('login keys', () => {
  test('the login keys are optional in the shared schema', () => {
    const config = loadConfig(CONTACT)
    for (const key of Object.keys(LOGIN)) {
      expect(config).not.toHaveProperty(key)
    }
  })

  test('requireConfigKeys names every missing key', () => {
    const config = loadConfig({ ...CONTACT, AUTH_SECRET: LOGIN.AUTH_SECRET })
    const error = configError(() =>
      requireConfigKeys(config, [
        'GOOGLE_CLIENT_ID',
        'AUTH_SECRET',
        'PUBLIC_BASE_URL',
      ]),
    )
    expect(error.message).toContain('GOOGLE_CLIENT_ID')
    expect(error.message).toContain('PUBLIC_BASE_URL')
    expect(error.message).not.toContain('AUTH_SECRET')
  })

  test('requireConfigKeys returns the keys with their values', () => {
    const config = loadConfig({ ...CONTACT, ...LOGIN })
    expect(
      requireConfigKeys(config, ['AUTH_SECRET', 'PUBLIC_BASE_URL']),
    ).toEqual({
      AUTH_SECRET: LOGIN.AUTH_SECRET,
      PUBLIC_BASE_URL: LOGIN.PUBLIC_BASE_URL,
    })
  })

  test('an AUTH_SECRET of 31 characters is rejected without echoing it', () => {
    const secret = 'b'.repeat(31)
    const error = configError(() =>
      loadConfig({ ...CONTACT, AUTH_SECRET: secret }),
    )
    expect(error.message).toMatch(/^ {2}AUTH_SECRET: /m)
    expect(error.message).not.toContain(secret)
  })

  test('a PUBLIC_BASE_URL that is not an http or https URL is rejected', () => {
    for (const value of ['chat.example', 'ftp://chat.example']) {
      expect(() => loadConfig({ ...CONTACT, PUBLIC_BASE_URL: value })).toThrow(
        /PUBLIC_BASE_URL/,
      )
    }
  })

  test('FIRST_ADMIN_EMAIL is trimmed and lowercased', () => {
    expect(
      loadConfig({ ...CONTACT, FIRST_ADMIN_EMAIL: '  Tiago@X.com ' })
        .FIRST_ADMIN_EMAIL,
    ).toBe('tiago@x.com')
  })

  test('a hosted server needs an https PUBLIC_BASE_URL', () => {
    const hosted = { ...CONTACT, HOSTED: 'true' }
    expect(() =>
      loadConfig({ ...hosted, PUBLIC_BASE_URL: 'http://chat.example' }),
    ).toThrow(/PUBLIC_BASE_URL/)
    expect(() =>
      loadConfig({ ...hosted, PUBLIC_BASE_URL: 'https://chat.example' }),
    ).not.toThrow()
    expect(() => loadConfig(hosted)).not.toThrow()
  })

  test('the two secret login keys are redacted from a logger', () => {
    expect(secretKeys).toContain('GOOGLE_CLIENT_SECRET')
    expect(secretKeys).toContain('AUTH_SECRET')
  })
})

describe('HTTP_PORT', () => {
  test('defaults to 8787', () => {
    expect(loadConfig(CONTACT).HTTP_PORT).toBe(8787)
  })

  test.each([
    ['0', 0],
    ['80', 80],
    ['65535', 65535],
  ])('parses %j as %d', (value, port) => {
    expect(loadConfig({ ...CONTACT, HTTP_PORT: value }).HTTP_PORT).toBe(port)
  })

  test.each([
    ['65536'],
    ['abc'],
    ['80.5'],
    ['0x1F90'],
    ['1e3'],
    ['-1'],
    [' 80 '],
  ])('rejects %j without echoing it', value => {
    const error = configError(() =>
      loadConfig({ ...CONTACT, HTTP_PORT: value }),
    )
    expect(error.message).toMatch(/^ {2}HTTP_PORT: /m)
    expect(error.message).not.toContain(value.trim())
  })
})

describe('CHAT_PORT', () => {
  test('defaults to 8789', () => {
    expect(loadConfig(CONTACT).CHAT_PORT).toBe(8789)
  })

  test.each([
    ['0', 0],
    ['8080', 8080],
  ])('parses %j as %d', (value, port) => {
    expect(loadConfig({ ...CONTACT, CHAT_PORT: value }).CHAT_PORT).toBe(port)
  })

  test.each([['abc'], ['-1'], ['65536']])(
    'rejects %j without echoing it',
    value => {
      const error = configError(() =>
        loadConfig({ ...CONTACT, CHAT_PORT: value }),
      )
      expect(error.message).toMatch(/^ {2}CHAT_PORT: /m)
      expect(error.message).not.toContain(value)
    },
  )
})

describe('ADMIN_PORT', () => {
  test('the chat and the admin API default to different ports', () => {
    const config = loadConfig(CONTACT)
    expect(config.CHAT_PORT).not.toBe(config.ADMIN_PORT)
  })

  test('ADMIN_PORT defaults to 8788', () => {
    expect(loadConfig(CONTACT).ADMIN_PORT).toBe(8788)
  })

  test.each(['65536', 'abc', '-1', '80.5'])(
    'ADMIN_PORT out of range is refused: %j',
    value => {
      const error = configError(() =>
        loadConfig({ ...CONTACT, ADMIN_PORT: value }),
      )
      expect(error.message).toMatch(/^ {2}ADMIN_PORT: /m)
    },
  )

  test('adminConfigSchema does not require HTTP_CONTACT', () => {
    expect(parseConfig(adminConfigSchema, {})).toMatchObject({
      ADMIN_PORT: 8788,
      RAW_STORE_PATH: 'data/raw',
    })
  })
})

describe('HTTP config', () => {
  test('requires HTTP_CONTACT', () => {
    for (const env of [{}, { HTTP_CONTACT: '' }]) {
      expect(configError(() => loadConfig(env)).message).toMatch(
        /^ {2}HTTP_CONTACT: /m,
      )
    }
  })

  test('accepts an email or an https URL as HTTP_CONTACT', () => {
    for (const contact of [
      'dev@example.com',
      'https://github.com/u/poe2-copilot',
    ]) {
      expect(loadConfig({ HTTP_CONTACT: contact }).HTTP_CONTACT).toBe(contact)
    }
  })

  test('rejects an http:// or bare-word HTTP_CONTACT', () => {
    for (const contact of [
      'http://x-q1.test',
      'tiago-q2',
      'https:/x-q3',
      'https://localhost',
      'mailto:dev-q4@example.com',
    ]) {
      const error = configError(() => loadConfig({ HTTP_CONTACT: contact }))
      expect(error.message).toMatch(/^ {2}HTTP_CONTACT: /m)
      expect(error.message).not.toContain(contact)
    }
  })

  test('defaults HTTP_MAX_WAIT_MS to 30000', () => {
    expect(loadConfig(CONTACT).HTTP_MAX_WAIT_MS).toBe(30000)
  })

  test('rejects an HTTP_MAX_WAIT_MS that is not a positive integer', () => {
    for (const value of ['abc', '0', '-5', '1.5']) {
      const error = configError(() =>
        loadConfig({ ...CONTACT, HTTP_MAX_WAIT_MS: value }),
      )
      expect(error.message).toMatch(/^ {2}HTTP_MAX_WAIT_MS: /m)
    }
  })
})

describe('chat limits', () => {
  test('the chat limits default to 8 rounds, 10 calls, 4 tools at once, 10 s and 20 s tool timeouts, 60 s per model call, 120 s per turn, 2 attempts and 3 failures', () => {
    expect(loadConfig(CONTACT)).toMatchObject(CHAT_DEFAULTS)
  })

  test('each chat limit rejects zero, a negative number and a fraction', () => {
    for (const key of Object.keys(CHAT_DEFAULTS).filter(
      name => !name.endsWith('_USD'),
    )) {
      for (const value of ['0', '-1', '1.5', 'abc']) {
        const error = configError(() =>
          loadConfig({ ...CONTACT, [key]: value }),
        )
        expect(error.message).toMatch(new RegExp(`^ {2}${key}: `, 'm'))
      }
    }
  })

  test('MEMORY_MAX_ENTRIES defaults to 20, takes 5 and rejects 0, 101 and abc', () => {
    expect(loadConfig(CONTACT).MEMORY_MAX_ENTRIES).toBe(20)
    expect(
      loadConfig({ ...CONTACT, MEMORY_MAX_ENTRIES: '5' }).MEMORY_MAX_ENTRIES,
    ).toBe(5)
    for (const value of ['0', '101', 'abc']) {
      const error = configError(() =>
        loadConfig({ ...CONTACT, MEMORY_MAX_ENTRIES: value }),
      )
      expect(error.message).toMatch(/^ {2}MEMORY_MAX_ENTRIES: /m)
    }
  })

  test('the memory pass settings: reviewer unset, 5 proposals, 5 reviews a day', () => {
    const config = loadConfig(CONTACT)
    expect(config.MODEL_MEMORY_REVIEW).toBeUndefined()
    expect(config.MEMORY_MAX_PROPOSALS).toBe(5)
    expect(config.MEMORY_REVIEWS_PER_USER_PER_DAY).toBe(5)
    expect(
      loadConfig({ ...CONTACT, MODEL_MEMORY_REVIEW: 'x/y' })
        .MODEL_MEMORY_REVIEW,
    ).toBe('x/y')
    for (const [key, value] of [
      ['MEMORY_MAX_PROPOSALS', '0'],
      ['MEMORY_MAX_PROPOSALS', '21'],
      ['MEMORY_REVIEWS_PER_USER_PER_DAY', '0'],
    ] as const) {
      expect(
        configError(() => loadConfig({ ...CONTACT, [key]: value })).message,
      ).toMatch(new RegExp(`^ {2}${key}: `, 'm'))
    }
  })

  test('CHAT_SESSION_CONTEXT_CHARS defaults to 3000 and rejects 0, abc and 20001', () => {
    expect(loadConfig(CONTACT).CHAT_SESSION_CONTEXT_CHARS).toBe(3000)
    for (const value of ['0', 'abc', '20001']) {
      expect(
        configError(() =>
          loadConfig({ ...CONTACT, CHAT_SESSION_CONTEXT_CHARS: value }),
        ).message,
      ).toMatch(/^ {2}CHAT_SESSION_CONTEXT_CHARS: /m)
    }
  })

  test('the spend caps default to 1 and 10 dollars and the message limit to 60 an hour', () => {
    expect(loadConfig(CONTACT)).toMatchObject({
      CHAT_SPEND_CAP_DAILY_USD: 1,
      CHAT_SPEND_CAP_MONTHLY_USD: 10,
      CHAT_MESSAGES_PER_HOUR: 60,
    })
  })

  test('a spend cap takes a decimal and rejects zero, a negative number and text', () => {
    expect(
      loadConfig({ ...CONTACT, CHAT_SPEND_CAP_DAILY_USD: '2.5' }),
    ).toMatchObject({ CHAT_SPEND_CAP_DAILY_USD: 2.5 })
    for (const key of [
      'CHAT_SPEND_CAP_DAILY_USD',
      'CHAT_SPEND_CAP_MONTHLY_USD',
    ]) {
      for (const value of ['0', '-1', 'abc', '1,5', '1e5', '1x5']) {
        const error = configError(() =>
          loadConfig({ ...CONTACT, [key]: value }),
        )
        expect(error.message).toMatch(new RegExp(`^ {2}${key}: `, 'm'))
      }
    }
  })

  test('the message limit is a whole number above zero', () => {
    for (const value of ['0', '-1', '1.5', 'abc']) {
      const error = configError(() =>
        loadConfig({ ...CONTACT, CHAT_MESSAGES_PER_HOUR: value }),
      )
      expect(error.message).toMatch(/^ {2}CHAT_MESSAGES_PER_HOUR: /m)
    }
  })

  test('the paste limits default to 8000 characters and 5 items, take a number string and reject zero and text', () => {
    expect(loadConfig(CONTACT)).toMatchObject({
      CHAT_PASTE_MAX_ITEM_CHARS: 8000,
      CHAT_PASTE_MAX_ITEMS: 5,
    })
    expect(loadConfig({ ...CONTACT, CHAT_PASTE_MAX_ITEMS: '3' })).toMatchObject(
      { CHAT_PASTE_MAX_ITEMS: 3 },
    )
    for (const key of ['CHAT_PASTE_MAX_ITEM_CHARS', 'CHAT_PASTE_MAX_ITEMS']) {
      for (const value of ['0', 'abc']) {
        const error = configError(() =>
          loadConfig({ ...CONTACT, [key]: value }),
        )
        expect(error.message).toMatch(new RegExp(`^ {2}${key}: `, 'm'))
      }
    }
  })

  test('the compaction settings default to 40000 tokens, 20 turns, 6 kept and 3 to fold, and chatSettingsSchema picks them', () => {
    expect(loadConfig(CONTACT)).toMatchObject({
      CHAT_COMPACT_TOKENS: 40000,
      CHAT_COMPACT_TURNS: 20,
      CHAT_KEEP_TURNS: 6,
      CHAT_COMPACT_MIN_FOLD: 3,
    })
    expect(Object.keys(chatSettingsSchema.shape).sort()).toEqual([
      'CHAT_COMPACT_MIN_FOLD',
      'CHAT_COMPACT_TOKENS',
      'CHAT_COMPACT_TURNS',
      'CHAT_KEEP_TURNS',
    ])
    expect(
      parseConfig(chatSettingsSchema, { CHAT_KEEP_TURNS: '8' }),
    ).toMatchObject({ CHAT_KEEP_TURNS: 8, CHAT_COMPACT_TOKENS: 40000 })
  })

  test('the compaction settings reject zero, a negative number and text', () => {
    for (const key of [
      'CHAT_COMPACT_TOKENS',
      'CHAT_COMPACT_TURNS',
      'CHAT_KEEP_TURNS',
      'CHAT_COMPACT_MIN_FOLD',
    ]) {
      for (const value of ['0', '-1', 'abc']) {
        const error = configError(() =>
          loadConfig({ ...CONTACT, [key]: value }),
        )
        expect(error.message).toMatch(new RegExp(`^ {2}${key}: `, 'm'))
      }
    }
  })

  test('the summary job settings default to 30 quiet minutes and a batch of 10, and jobSettingsSchema picks them', () => {
    expect(loadConfig(CONTACT)).toMatchObject({
      CHAT_SUMMARY_QUIET_MINUTES: 30,
      CHAT_SUMMARY_BATCH: 10,
    })
    expect(Object.keys(jobSettingsSchema.shape).sort()).toEqual([
      'CHAT_PURGE_GRACE_DAYS',
      'CHAT_RETENTION_DAYS',
      'CHAT_SUMMARY_BATCH',
      'CHAT_SUMMARY_QUIET_MINUTES',
      'MEMORY_MAX_ENTRIES',
      'MEMORY_MAX_PROPOSALS',
      'MEMORY_REVIEWS_PER_USER_PER_DAY',
      'MODEL_MEMORY_REVIEW',
    ])
    expect(parseConfig(jobSettingsSchema, { CHAT_SUMMARY_BATCH: '3' })).toEqual(
      {
        CHAT_SUMMARY_QUIET_MINUTES: 30,
        CHAT_SUMMARY_BATCH: 3,
        CHAT_RETENTION_DAYS: 30,
        CHAT_PURGE_GRACE_DAYS: 14,
        MEMORY_MAX_PROPOSALS: 5,
        MEMORY_REVIEWS_PER_USER_PER_DAY: 5,
        MEMORY_MAX_ENTRIES: 20,
      },
    )
  })

  test('the retention settings default to 30 days and a 14 day grace period', () => {
    expect(loadConfig(CONTACT)).toMatchObject({
      CHAT_RETENTION_DAYS: 30,
      CHAT_PURGE_GRACE_DAYS: 14,
    })
  })

  test('the chat job settings are whole numbers above zero', () => {
    for (const key of [
      'CHAT_SUMMARY_QUIET_MINUTES',
      'CHAT_SUMMARY_BATCH',
      'CHAT_RETENTION_DAYS',
      'CHAT_PURGE_GRACE_DAYS',
    ]) {
      for (const value of ['0', '-1', '1.5', 'abc']) {
        const error = configError(() =>
          loadConfig({ ...CONTACT, [key]: value }),
        )
        expect(error.message).toMatch(new RegExp(`^ {2}${key}: `, 'm'))
      }
    }
  })

  test('none of the new keys is a secret', () => {
    for (const key of [
      'CHAT_SPEND_CAP_DAILY_USD',
      'CHAT_SPEND_CAP_MONTHLY_USD',
      'CHAT_MESSAGES_PER_HOUR',
    ]) {
      expect(secretKeys).not.toContain(key)
    }
  })

  test('a chat limit set in the environment is read as a number', () => {
    expect(loadConfig({ ...CONTACT, CHAT_TOOL_ROUNDS: '3' })).toMatchObject({
      CHAT_TOOL_ROUNDS: 3,
    })
  })
})

describe.each(['JOBS_DISABLED_SCHEDULES', 'JOBS_DISABLED'] as const)(
  '%s',
  key => {
    test(`${key} splits, trims and de-duplicates names`, () => {
      const cases: [string | undefined, string[]][] = [
        [undefined, []],
        ['', []],
        ['a,b', ['a', 'b']],
        [' a , ,b ', ['a', 'b']],
        ['a,a', ['a']],
        [',', []],
      ]
      for (const [value, expected] of cases) {
        expect(
          loadConfig({ ...CONTACT, [key]: value })[key],
          `value ${JSON.stringify(value)}`,
        ).toEqual(expected)
      }
    })
  },
)

describe('RAW_STORE_PATH', () => {
  test('RAW_STORE_PATH defaults to data/raw when unset or empty', () => {
    expect(parseConfig(rawStoreConfigSchema, {}).RAW_STORE_PATH).toBe(
      'data/raw',
    )
    expect(
      parseConfig(rawStoreConfigSchema, { RAW_STORE_PATH: '' }).RAW_STORE_PATH,
    ).toBe('data/raw')
  })

  test('RAW_STORE_PATH keeps an explicit value', () => {
    expect(
      parseConfig(rawStoreConfigSchema, { RAW_STORE_PATH: '/srv/raw' })
        .RAW_STORE_PATH,
    ).toBe('/srv/raw')
  })

  test('the raw store config needs no other key', () => {
    expect(parseConfig(rawStoreConfigSchema, {})).toEqual({
      RAW_STORE_PATH: 'data/raw',
    })
  })
})

describe('parseConfig', () => {
  const schema = z.object({
    REQ: z.string(),
    SECRET: z.string().optional(),
  })

  test('treats an empty string as missing for a required var', () => {
    const error = configError(() => parseConfig(schema, { REQ: '' }))
    expect(error.message).toMatch(/^ {2}REQ: /m)
  })

  test('never echoes a secret given next to a missing var', () => {
    const error = configError(() =>
      parseConfig(schema, { SECRET: 'abc-value-77' }),
    )
    expect(error.message).toMatch(/^ {2}REQ: /m)
    expect(error.message).not.toContain('abc-value-77')
  })
})

describe('.env.example', () => {
  const root = findRepoRoot()
  if (root === undefined) throw new Error('repo root not found')
  const example = parseEnv(readFileSync(join(root, '.env.example'), 'utf8'))

  test('.env.example lists exactly the schema keys', () => {
    expect(Object.keys(example).sort()).toEqual(
      Object.keys(configSchema.shape).sort(),
    )
  })

  test('.env.example as written fails on the blank HTTP_CONTACT', () => {
    const issues = configError(() => loadConfig(example))
      .message.split('\n')
      .slice(1)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatch(/^ {2}HTTP_CONTACT: /)
  })

  test('.env.example values pass validation once required keys are filled', () => {
    expect(() => loadConfig({ ...example, ...CONTACT })).not.toThrow()
  })
})
