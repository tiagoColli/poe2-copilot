import { prepareTestDatabase } from '@poe2/db/testing'
import type { TestProject } from 'vitest/node'

export default async function setup({ provide }: TestProject): Promise<void> {
  const { jobSchemaVersion } = await prepareTestDatabase(process.env)
  provide('testDatabasePrepared', true)
  provide('testJobSchemaVersion', jobSchemaVersion)
}
