import { expect, test } from 'vitest'
import { name } from './index.ts'

test('exports name', () => {
  expect(name).toBe('core')
})
