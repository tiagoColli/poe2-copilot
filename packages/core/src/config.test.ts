import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { ConfigError, configSchema, loadConfig, parseConfig } from './config.ts'
import { findRepoRoot } from './env-file.ts'

function configError(fn: () => unknown): ConfigError {
  try {
    fn()
  } catch (error) {
    if (error instanceof ConfigError) return error
    throw error
  }
  throw new Error('expected a ConfigError')
}

describe('loadConfig', () => {
  test('returns typed defaults for an empty env', () => {
    const config = loadConfig({})
    expect(config).toEqual({ NODE_ENV: 'production', LOG_LEVEL: 'info' })
  })

  test('parses valid values from env', () => {
    expect(loadConfig({ NODE_ENV: 'development', LOG_LEVEL: 'debug' })).toEqual(
      {
        NODE_ENV: 'development',
        LOG_LEVEL: 'debug',
      },
    )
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
    expect(loadConfig({ LOG_LEVEL: '' }).LOG_LEVEL).toBe('info')
  })

  test('drops keys the schema does not know', () => {
    expect(loadConfig({ PATH: '/x', HOME: '/y', LOG_LEVEL: 'debug' })).toEqual({
      NODE_ENV: 'production',
      LOG_LEVEL: 'debug',
    })
  })

  test('returns a frozen config', () => {
    const config = loadConfig({}) as { LOG_LEVEL: string }
    expect(() => {
      config.LOG_LEVEL = 'x'
    }).toThrow(TypeError)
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

  test('.env.example values pass validation', () => {
    expect(() => loadConfig(example)).not.toThrow()
  })
})
