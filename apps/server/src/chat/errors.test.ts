import { ModelCallError, ModelUnavailableError } from '@poe2/model'
import { APICallError, RetryError } from 'ai'
import { describe, expect, test } from 'vitest'
import {
  CallLimitReached,
  ModelCallRefused,
  classifyModelError,
  describeModelError,
} from './errors.ts'

function api(statusCode: number | undefined, message = 'provider text') {
  return new APICallError({
    message,
    url: 'https://openrouter.ai/api/v1/chat/completions',
    requestBodyValues: { messages: [{ content: 'SENTINEL' }] },
    ...(statusCode !== undefined && { statusCode }),
    isRetryable: statusCode === 429 || (statusCode ?? 0) >= 500,
    responseBody: '{"error":"SENTINEL"}',
  })
}

function retried(lastError: unknown) {
  return new RetryError({
    message: 'Failed after 3 attempts',
    reason: 'maxRetriesExceeded',
    errors: [lastError],
  })
}

describe('classifyModelError', () => {
  test.each([
    [401, 'model_unavailable', /key was refused/],
    [402, 'model_unavailable', /out of model credit/],
    [403, 'model_unavailable', /declined the request/],
    [429, 'model_unavailable', /busy/],
    [500, 'model_unavailable', /problem at the provider/],
    [502, 'model_unavailable', /problem at the provider/],
    [503, 'model_unavailable', /problem at the provider/],
    [504, 'model_unavailable', /problem at the provider/],
    [408, 'model_unavailable', /problem at the provider/],
    [undefined, 'model_unavailable', /problem at the provider/],
    [400, 'model_error', /something went wrong with the model/i],
    [404, 'model_error', /something went wrong with the model/i],
    [422, 'model_error', /something went wrong with the model/i],
  ] as const)(
    'classifyModelError gives a fixed safe message per status (%s)',
    (status, reason, message) => {
      for (const error of [api(status), retried(api(status))]) {
        const result = classifyModelError(error)
        expect(result.reason).toBe(reason)
        expect(result.message).toMatch(message)
      }
    },
  )

  test('a status carried by a ModelCallError is classified the same way', () => {
    const error = new ModelCallError('x', { status: 429, retryable: true })
    expect(classifyModelError(error).message).toMatch(/busy/)
  })

  test('a missing model key reads as the model being unavailable', () => {
    expect(classifyModelError(new ModelUnavailableError()).reason).toBe(
      'model_unavailable',
    )
  })

  test("classifyModelError never contains the provider's text or the request URL", () => {
    const errors = [
      api(500, 'secret provider text sk-or-abc'),
      api(400, 'see https://openrouter.ai/x?key=sk-or-abc'),
      new Error('boom https://evil.example/ sk-or-abc'),
    ]
    for (const error of errors) {
      const { message } = classifyModelError(error)
      expect(message).not.toMatch(/sk-or|https?:|openrouter|provider text/i)
    }
  })

  test('a ModelCallRefused carries its own message', () => {
    for (const error of [
      new ModelCallRefused('Daily limit reached'),
      retried(new ModelCallRefused('Daily limit reached')),
    ]) {
      expect(classifyModelError(error)).toEqual({
        reason: 'refused',
        message: 'Daily limit reached',
      })
    }
  })

  test('a ModelCallRefused carries its own code, and none when none was given', () => {
    const coded = new ModelCallRefused('Over the cap', 'spend_cap')
    expect(classifyModelError(coded)).toEqual({
      reason: 'refused',
      message: 'Over the cap',
      code: 'spend_cap',
    })
    expect(classifyModelError(retried(coded)).code).toBe('spend_cap')
    expect('code' in classifyModelError(new ModelCallRefused('x'))).toBe(false)
  })

  test('the call limit has its own reason', () => {
    expect(classifyModelError(new CallLimitReached(10)).reason).toBe(
      'call_limit',
    )
  })

  test('any other error gets the generic message', () => {
    expect(classifyModelError(new Error('x'))).toEqual({
      reason: 'model_error',
      message: expect.stringMatching(
        /something went wrong with the model/i,
      ) as string,
    })
  })
})

describe('describeModelError', () => {
  test('describeModelError gives the name, status, retryable flag and reason, and nothing else', () => {
    const described = describeModelError(retried(api(500)))
    expect(described).toEqual({
      name: 'AI_APICallError',
      statusCode: 500,
      isRetryable: true,
      reason: 'model_unavailable',
    })
    expect(JSON.stringify(described)).not.toContain('SENTINEL')
    expect(
      JSON.stringify(describeModelError(new Error('SENTINEL'))),
    ).not.toContain('SENTINEL')
  })
})
