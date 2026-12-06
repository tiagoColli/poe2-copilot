import { ConfigError } from '@poe2/core'
import { describe, expect, test, vi } from 'vitest'
import { createDb, createPool, type DbOptions } from './client.ts'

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

describe('statement and query timeouts', () => {
  const url = 'postgres://u:p@127.0.0.1:1/db'

  async function poolOptions(options?: DbOptions) {
    const handle = createDb(url, options)
    const { statement_timeout, query_timeout } = handle.pool.options
    await handle.close()
    return { statement_timeout, query_timeout }
  }

  test('the statement timeout sets both pg options', async () => {
    expect(await poolOptions({ statementTimeoutMs: 300 })).toEqual({
      statement_timeout: 300,
      query_timeout: 5300,
    })
  })

  test('without the options the pool has no timeouts', async () => {
    expect(await poolOptions()).toEqual({
      statement_timeout: undefined,
      query_timeout: undefined,
    })
    const pool = createPool(url)
    expect(pool.options.statement_timeout).toBeUndefined()
    expect(pool.options.query_timeout).toBeUndefined()
    await pool.end()
  })

  test('both timeouts are passed on as given', async () => {
    expect(
      await poolOptions({ statementTimeoutMs: 300, queryTimeoutMs: 900 }),
    ).toEqual({ statement_timeout: 300, query_timeout: 900 })
  })

  test('a client timeout alone sets no statement timeout', async () => {
    expect(await poolOptions({ queryTimeoutMs: 300 })).toEqual({
      statement_timeout: undefined,
      query_timeout: 300,
    })
  })

  const notWhole = [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]
  test.each(
    (['statementTimeoutMs', 'queryTimeoutMs'] as const).flatMap(option =>
      notWhole.map(value => [option, value] as const),
    ),
  )('%s of %s is refused', (option, value) => {
    expect(() => createDb(url, { [option]: value })).toThrow(
      new Error(`database: ${option} must be a positive whole number`),
    )
  })

  test.each([300, 200])(
    'a client timeout of %i ms at or under a 300 ms statement timeout is refused',
    queryTimeoutMs => {
      expect(() =>
        createDb(url, { statementTimeoutMs: 300, queryTimeoutMs }),
      ).toThrow(
        new Error(
          'database: queryTimeoutMs must be larger than statementTimeoutMs',
        ),
      )
    },
  )

  test.each(['statement_timeout', 'query_timeout'])(
    'a URL that sets %s is refused when a timeout option is given, without the URL',
    param => {
      const withParam = `postgres://u:secret-pw@127.0.0.1:1/db?${param}=0`
      let thrown: unknown
      try {
        createDb(withParam, { statementTimeoutMs: 300 })
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(ConfigError)
      expect((thrown as Error).message).toBe(
        `DATABASE_URL must not set ${param}: the process sets its own`,
      )
    },
  )

  test('a URL that sets a timeout is left alone when no option is given', async () => {
    const handle = createDb(`${url}?statement_timeout=700`)
    expect(handle.pool.options.connectionString).toContain('statement_timeout')
    await handle.close()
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
