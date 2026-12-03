import { expect, test } from 'vitest'

test('server entry loads', async () => {
  await expect(import('./index.ts')).resolves.toBeDefined()
})
