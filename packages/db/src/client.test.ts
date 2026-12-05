import { ConfigError } from '@poe2/core'
import { describe, expect, test, vi } from 'vitest'
import { createDb } from './client.ts'

describe('createDb', () => {
  test('createDb without DATABASE_URL throws a ConfigError naming it', () => {
    expect(() => createDb(undefined)).toThrow(
      new ConfigError('DATABASE_URL is required to open the database'),
    )
  })

  test('names the key it was given', () => {
    expect(() => createDb(undefined, { key: 'TEST_DATABASE_URL' })).toThrow(
      'TEST_DATABASE_URL is required to open the database',
    )
  })
})

describe('connect timeout', () => {
  test('a pool waits for a connection without a limit unless one is given', async () => {
    const url = 'postgres://u:p@127.0.0.1:1/db'
    const plain = createDb(url)
    const limited = createDb(url, { connectTimeoutMs: 1234 })
    expect(plain.pool.options.connectionTimeoutMillis ?? 0).toBe(0)
    expect(limited.pool.options.connectionTimeoutMillis).toBe(1234)
    await plain.close()
    await limited.close()
  })
})

describe('pool errors', () => {
  test('an idle pool error goes to onError instead of crashing', async () => {
    const seen: Error[] = []
    const handle = createDb('postgres://u:p@127.0.0.1:1/db', {
      onError: error => seen.push(error),
    })
    handle.pool.emit('error', new Error('idle client lost'))
    expect(seen.map(error => error.message)).toEqual(['idle client lost'])
    await handle.close()
  })

  test('by default prints the pool error to stderr without the URL', async () => {
    const url = 'postgres://u:pw-pool-61@127.0.0.1:1/db'
    const stderr = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    const handle = createDb(url)
    handle.pool.emit('error', new Error(`lost ${url}`))
    expect(stderr).toHaveBeenCalledWith('database pool error: lost [REDACTED]')
    stderr.mockRestore()
    await handle.close()
  })

  test('close can be called twice', async () => {
    const handle = createDb('postgres://u:p@127.0.0.1:1/db')
    await handle.close()
    await expect(handle.close()).resolves.toBeUndefined()
  })
})
