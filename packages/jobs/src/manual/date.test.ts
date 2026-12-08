import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { manualDate, toInstant } from './date.ts'

describe('manualDate', () => {
  test.each([
    ['D1', '2026-12-11', '2026-12-11T00:00:00.000Z'],
    ['D2', '2026-12-11T19:00:00Z', '2026-12-11T19:00:00.000Z'],
    ['D3', '2026-12-11T19:00:00+02:00', '2026-12-11T17:00:00.000Z'],
  ])('%s: %s is an instant', (_row, text, instant) => {
    expect(manualDate.safeParse(text).success).toBe(true)
    expect(toInstant(text).toISOString()).toBe(instant)
  })

  test.each([
    ['D4', '2026-02-30'],
    ['D5', '2026-12-11T19:00:00'],
    ['D6', '11/12/2026'],
    ['D6', ''],
    ['D8', '2026-12-11T19:00Z'],
    ['D8', '2026-12-11t19:00:00z'],
  ])('%s: %j is refused', (_row, text) => {
    expect(manualDate.safeParse(text).success).toBe(false)
  })

  test('D7: the JSON Schema is a date or a date-time', () => {
    const schema = z.toJSONSchema(manualDate, { io: 'input' })
    expect(schema).toMatchObject({
      anyOf: [{ format: 'date' }, { format: 'date-time' }],
    })
  })
})
