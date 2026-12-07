import { expect, test } from 'vitest'
import { parseItemText } from '../index.ts'

test('parseItemText is exported from @poe2/core', () => {
  const result = parseItemText('hello world')
  expect(result.ok).toBe(false)
})
