import { createLogger } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { describe, expect, test } from 'vitest'
import {
  formatIssuePath,
  SourceError,
  SourceResponseError,
  errorText,
  SourceSchemaError,
} from './errors.ts'

const FIELDS = {
  source: 'demo',
  endpoint: 'list',
  url: 'https://s.test/list?id=[REDACTED]',
}

describe('formatIssuePath', () => {
  test.each([
    [[], '(root)'],
    [[0, 'name'], '[0].name'],
    [['lines', 3, 'id'], 'lines[3].id'],
    [['a b'], '["a b"]'],
    [[0], '[0]'],
    [['core', 'rates', 'chaos'], 'core.rates.chaos'],
  ] as const)('%j is written as %s', (path, expected) => {
    expect(formatIssuePath(path)).toBe(expected)
  })
})

describe('SourceResponseError', () => {
  test('carries the code, source, endpoint, url and status', () => {
    const error = new SourceResponseError({ ...FIELDS, status: 404 })
    expect(error).toBeInstanceOf(SourceError)
    expect(error).toMatchObject({
      name: 'SourceResponseError',
      code: 'POE2_SOURCE_RESPONSE',
      ...FIELDS,
      status: 404,
      message: 'demo list: HTTP 404 for https://s.test/list?id=[REDACTED]',
    })
  })
})

describe('SourceResponseError body', () => {
  const BODY = '{"secret-ish":"body text"}'

  test('the body is readable but not an own enumerable key, so JSON leaves it out', () => {
    const error = new SourceResponseError({
      ...FIELDS,
      status: 404,
      body: BODY,
    })
    expect(error.body).toBe(BODY)
    expect(Object.keys(error)).not.toContain('body')
    expect(JSON.stringify(error)).not.toContain('body text')
  })

  test('an error logged with err keeps its status and leaves the body out', () => {
    const out = capture()
    const logger = createLogger(
      { level: 'info', nodeEnv: 'production', secrets: {} },
      out.stream,
    )
    const error = new SourceResponseError({
      ...FIELDS,
      status: 404,
      body: BODY,
    })
    logger.error({ err: error }, 'source failed')
    const [line] = out.lines()
    expect(line?.err).toMatchObject({ status: 404 })
    expect(out.text()).not.toContain('body text')
    expect(out.text()).not.toContain('"body"')
  })

  test('the message and errorText are the same with or without a body', () => {
    const plain = new SourceResponseError({ ...FIELDS, status: 404 })
    const withBody = new SourceResponseError({
      ...FIELDS,
      status: 404,
      body: BODY,
    })
    expect(withBody.message).toBe(plain.message)
    expect(errorText(withBody)).toBe(errorText(plain))
    expect(errorText(withBody)).not.toContain('body text')
  })

  test('no body given leaves body undefined', () => {
    const error = new SourceResponseError({ ...FIELDS, status: 500 })
    expect(error.body).toBeUndefined()
  })
})

describe('SourceSchemaError', () => {
  const fetchedAt = new Date(1000)

  test('carries the code, source, endpoint, url, fetchedAt and cache', () => {
    const error = new SourceSchemaError({
      ...FIELDS,
      fetchedAt,
      cache: 'hit',
      issues: [{ path: [0, 'name'], message: 'Invalid input' }],
    })
    expect(error).toBeInstanceOf(SourceError)
    expect(error).toMatchObject({
      name: 'SourceSchemaError',
      code: 'POE2_SOURCE_SCHEMA',
      ...FIELDS,
      fetchedAt,
      cache: 'hit',
      issues: [{ path: [0, 'name'], message: 'Invalid input' }],
      issueCount: 1,
    })
    expect(error.message).toBe(
      'demo list: the response from https://s.test/list?id=[REDACTED] does not match its schema ([0].name: Invalid input)',
    )
  })

  test('SourceSchemaError keeps 20 issues and the full count', () => {
    const issues = Array.from({ length: 2000 }, (_, row) => ({
      path: [row, 'name'],
      message: 'Invalid input',
    }))
    const error = new SourceSchemaError({
      ...FIELDS,
      fetchedAt,
      cache: 'miss',
      issues,
    })
    expect(error.issueCount).toBe(2000)
    expect(error.issues).toEqual(issues.slice(0, 20))
    expect(error.message).toContain(
      '([0].name: Invalid input; [1].name: Invalid input; [2].name: Invalid input; 1997 more)',
    )
  })

  test('keeps only the path and message of each issue', () => {
    const issue = { path: [0], message: 'bad', input: 'tok-in-1', code: 'x' }
    const error = new SourceSchemaError({
      ...FIELDS,
      fetchedAt,
      cache: 'miss',
      issues: [issue],
    })
    expect(error.issues).toEqual([{ path: [0], message: 'bad' }])
    expect(error.issues[0]?.path).not.toBe(issue.path)
  })
})
