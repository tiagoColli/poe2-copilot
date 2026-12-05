import type { Db } from '@poe2/db'
import { describe, expect, test } from 'vitest'
import { requireDb, ToolError } from './define.ts'
import { testToolContext } from './test-context.ts'

describe('requireDb', () => {
  test('requireDb returns the database', () => {
    const db = Symbol('db') as unknown as Db
    expect(requireDb(testToolContext({ db }))).toBe(db)
  })

  test('requireDb throws a ToolError without one', () => {
    const failure = (() => {
      try {
        return requireDb(testToolContext())
      } catch (error) {
        return error
      }
    })()
    expect(failure).toBeInstanceOf(ToolError)
    expect((failure as Error).message).toBe(
      'This tool needs the database, and this server has none (DATABASE_URL is not set)',
    )
  })
})

describe('testToolContext', () => {
  test('without sources, fetch rejects and says so', async () => {
    const { sources } = testToolContext()
    await expect((sources.fetch as () => Promise<unknown>)()).rejects.toThrow(
      'this test context has no sources',
    )
  })

  test('overrides replace the defaults', () => {
    expect(testToolContext({ requestId: 'r-9' }).requestId).toBe('r-9')
    expect(testToolContext().db).toBeUndefined()
  })
})
