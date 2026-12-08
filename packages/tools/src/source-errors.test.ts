import * as core from '@poe2/core'
import {
  HttpAuthError,
  HttpClientError,
  HttpDeniedHostError,
  HttpForbiddenUrlError,
  HttpNetworkError,
  HttpOriginError,
  HttpRequestError,
  HttpStatusError,
  RateLimitWaitError,
} from '@poe2/core'
import * as sources from '@poe2/sources'
import {
  SourceError,
  SourceRefusedError,
  SourceResponseError,
  SourceSchemaError,
} from '@poe2/sources'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { ToolError } from './define.ts'
import { sourceToolError } from './source-errors.ts'

const URL_WITH_TOKENS = 'https://h.test/acct/tok-p-2/x?key=tok-q-1'
const TOKENS = ['tok-q-1', 'tok-p-2', 'tok-db-3', 'tok-i-4']

function withCause<E extends Error>(error: E): E {
  error.cause = new Error('postgres://u:tok-db-3@h/db')
  return error
}

const fields = {
  source: 'poe-ninja',
  endpoint: 'leagues',
  url: URL_WITH_TOKENS,
}

const mapped: Record<string, { error: Error; text: string }> = {
  RateLimitWaitError: {
    error: withCause(
      new RateLimitWaitError('trade2', 'tok-p-2', 61_500, 30_000),
    ),
    text: 'trade2 is rate limited: try again in 62 s',
  },
  HttpStatusError: {
    error: withCause(new HttpStatusError('poe-ninja', 503, 3, URL_WITH_TOKENS)),
    text: 'poe-ninja answered HTTP 503',
  },
  HttpAuthError: {
    error: withCause(new HttpAuthError('ggg', 403, URL_WITH_TOKENS)),
    text: 'ggg refused the request (HTTP 403)',
  },
  HttpNetworkError: {
    error: new HttpNetworkError(
      'poe-ninja',
      'ENOTFOUND',
      URL_WITH_TOKENS,
      new Error(
        'getaddrinfo ENOTFOUND tok-db-3.example postgres://u:tok-db-3@h',
      ),
    ),
    text: 'poe-ninja could not be reached',
  },
  SourceResponseError: {
    error: withCause(new SourceResponseError({ ...fields, status: 404 })),
    text: 'poe-ninja answered HTTP 404 (leagues)',
  },
  SourceSchemaError: {
    error: withCause(
      new SourceSchemaError({
        ...fields,
        fetchedAt: new Date(0),
        cache: 'miss',
        issues: [{ path: ['tok-i-4'], message: 'tok-i-4 https://x.test/' }],
      }),
    ),
    text: 'poe-ninja changed its response format (leagues)',
  },
  SourceRefusedError: {
    error: withCause(new SourceRefusedError(fields)),
    text: 'poe-ninja is not available on this server',
  },
}

const notMapped: Record<string, Error> = {
  HttpRequestError: new HttpRequestError('nope', 'nope: unknown HTTP source'),
  HttpOriginError: new HttpOriginError('poe-ninja', 'https://poe.ninja'),
  HttpForbiddenUrlError: new HttpForbiddenUrlError('poe-ninja'),
  HttpDeniedHostError: new HttpDeniedHostError('poe-ninja', 'maxroll.gg'),
}

function exportedSubclasses(
  module: object,
  base: abstract new (...args: never[]) => Error,
): string[] {
  return Object.values(module).flatMap((value: unknown) =>
    typeof value === 'function' &&
    (value as { prototype: unknown }).prototype instanceof base
      ? [value.name]
      : [],
  )
}

function sameSet(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    new Set(left).size === left.length &&
    new Set(right).size === right.length &&
    left.every(name => right.includes(name))
  )
}

describe('sourceToolError', () => {
  test.each(Object.entries(mapped))(
    '%s becomes a ToolError with its message',
    (_name, { error, text }) => {
      const result = sourceToolError(error)
      expect(result).toBeInstanceOf(ToolError)
      expect(result?.message).toBe(text)
    },
  )

  test.each([
    [30_001, 30_000, '31 s'],
    [500, 30_000, '1 s'],
    [1000, 30_000, '1 s'],
    [15_000, 30_000, '15 s'],
    [0, 0, '1 s'],
  ])(
    'a needed wait of %i ms (budget %i ms) reads "%s", and the budget is not shown',
    (neededMs, maxWaitMs, shown) => {
      const text = sourceToolError(
        new RateLimitWaitError('trade2', undefined, neededMs, maxWaitMs),
      )?.message
      expect(text).toBe(`trade2 is rate limited: try again in ${shown}`)
      if (neededMs === 15_000) expect(text).not.toContain('30')
    },
  )

  test.each([
    ...Object.entries(notMapped),
    ['a ZodError', new z.ZodError([])],
    ['an Error', new Error('https://h.test/?key=tok-q-1')],
    ['a TypeError', new TypeError('x')],
    ['a ToolError', new ToolError('mine')],
    ['text', 'text'],
    ['undefined', undefined],
    ['null', null],
  ])('%s is not a source failure', (_name, value) => {
    expect(sourceToolError(value)).toBeUndefined()
  })

  test.each(Object.entries(mapped))(
    'no token from the query, the path, the cause or an issue reaches the message (%s)',
    (_name, { error }) => {
      expect(JSON.stringify([error.message, error.cause, error])).toMatch(
        /tok-/,
      )
      const result = sourceToolError(error)
      const text = `${result?.message ?? ''} ${String(result?.cause)}`
      for (const token of TOKENS) expect(text).not.toContain(token)
      expect(text).not.toContain('://')
    },
  )

  test('every client and source error class is mapped or listed as not mapped', () => {
    const exported = [
      ...exportedSubclasses(core, HttpClientError),
      ...exportedSubclasses(sources, SourceError),
    ]
    expect(exported.length).toBeGreaterThan(0)
    const decided = [...Object.keys(mapped), ...Object.keys(notMapped)]
    expect([...exported].sort()).toEqual([...decided].sort())
    expect(sameSet(exported, decided)).toBe(true)
    for (const [name, sample] of [
      ...Object.entries(mapped).map(
        ([key, each]) => [key, each.error] as const,
      ),
      ...Object.entries(notMapped),
    ]) {
      expect(sample.constructor.name).toBe(name)
    }
  })

  test('the set comparison fails on a renamed entry and on a repeated one', () => {
    expect(sameSet(['a', 'b'], ['b', 'a'])).toBe(true)
    expect(sameSet(['a', 'b'], ['a', 'c'])).toBe(false)
    expect(sameSet(['a', 'b'], ['a', 'a'])).toBe(false)
    expect(sameSet(['a', 'a'], ['a', 'b'])).toBe(false)
    expect(sameSet(['a'], ['a', 'b'])).toBe(false)
  })
})
