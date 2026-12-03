import { expect, test } from 'vitest'
import config from '../drizzle.config.ts'
import { casing } from './casing.ts'

test('drizzle-kit generates with the shared casing and no credentials', () => {
  expect(config).toEqual({
    dialect: 'postgresql',
    schema: './src/schema/index.ts',
    out: './migrations',
    casing,
  })
})
