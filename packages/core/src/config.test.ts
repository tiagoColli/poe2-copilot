import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import {
  adminConfigSchema,
  ConfigError,
  configSchema,
  loadConfig,
  loadDatabaseConfig,
  parseConfig,
  rawStoreConfigSchema,
  secretKeys,
} from './config.ts'
import { findRepoRoot } from './env-file.ts'

const CONTACT = { HTTP_CONTACT: 'dev@example.com' }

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

describe('loadConfig', () => {
  test('returns typed defaults for an empty env', () => {
    const config = loadConfig(CONTACT)
    expect(config).toEqual({
      NODE_ENV: 'production',
      LOG_LEVEL: 'info',
      HTTP_PORT: 8787,
      ADMIN_PORT: 8788,
      HTTP_CONTACT: 'dev@example.com',
      HTTP_MAX_WAIT_MS: 30000,
      JOBS_DISABLED_SCHEDULES: [],
      JOBS_DISABLED: [],
      RAW_STORE_PATH: 'data/raw',
      HOSTED: false,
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
      HTTP_CONTACT: 'dev@example.com',
      HTTP_MAX_WAIT_MS: 5000,
      JOBS_DISABLED_SCHEDULES: [],
      JOBS_DISABLED: [],
      RAW_STORE_PATH: 'data/raw',
      HOSTED: false,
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
      HTTP_CONTACT: 'dev@example.com',
      HTTP_MAX_WAIT_MS: 30000,
      JOBS_DISABLED_SCHEDULES: [],
      JOBS_DISABLED: [],
      RAW_STORE_PATH: 'data/raw',
      HOSTED: false,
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
    ])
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

describe('ADMIN_PORT', () => {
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
