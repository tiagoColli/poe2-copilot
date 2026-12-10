import { loadEnvFile } from '@poe2/core'
import { prepareTestDatabase } from '@poe2/db/testing'
import type { TestProject } from 'vitest/node'
import { assertCanRun } from './guard.ts'

export default async function setup({ provide }: TestProject): Promise<void> {
  loadEnvFile(process.env)
  assertCanRun(process.env)
  const { jobSchemaVersion } = await prepareTestDatabase(process.env)
  provide('testDatabasePrepared', true)
  provide('testJobSchemaVersion', jobSchemaVersion)
}
