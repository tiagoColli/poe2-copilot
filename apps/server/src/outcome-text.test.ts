import { describe, expect, test } from 'vitest'
import { failureText } from './outcome-text.ts'

describe('failureText', () => {
  test('failureText gives one sentence for invalid input (with every issue), unknown tool, tool error and failure with the request id', () => {
    expect(
      failureText({
        requestId: 'r1',
        kind: 'invalid_input',
        issues: [
          { path: ['a'], message: 'Required' },
          { path: ['b', 0, 'c'], message: 'Too small' },
          { path: [], message: 'Bad' },
        ],
      }),
    ).toBe('Invalid input: a: Required; b.0.c: Too small; (root): Bad')
    expect(failureText({ requestId: 'r1', kind: 'unknown_tool' })).toBe(
      'Unknown tool',
    )
    expect(
      failureText({
        requestId: 'r1',
        kind: 'tool_error',
        message: 'poe2scout answered HTTP 503',
      }),
    ).toBe('poe2scout answered HTTP 503')
    expect(failureText({ requestId: 'r1', kind: 'failed' })).toBe(
      'Tool failed (requestId r1)',
    )
  })
})
