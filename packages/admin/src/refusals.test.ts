import { describe, expect, test } from 'vitest'
import { REFUSAL_STATUS, refusalStatus } from './refusals.ts'

describe('refusalStatus', () => {
  test.each([
    ['unknown_job', 404],
    ['not_on_demand', 409],
    ['form_only', 409],
    ['invalid_params', 400],
    ['bad_run_key', 422],
    ['queue_missing', 409],
    ['busy', 409],
  ] as const)(
    'every refusal kind maps to its status: %s is %i',
    (kind, status) => {
      expect(refusalStatus(kind)).toBe(status)
    },
  )

  test('the map holds exactly the seven kinds', () => {
    expect(Object.keys(REFUSAL_STATUS)).toHaveLength(7)
  })
})
