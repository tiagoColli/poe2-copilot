import { afterAll, describe } from 'vitest'
import { runStoreContract } from './run-store-contract.ts'
import { createRunStore } from './run-store.ts'
import { testConfig } from './test-databases.ts'
import { createTestDb, withRollback } from './testing.ts'

const handle = createTestDb(testConfig())

afterAll(async () => {
  await handle.close()
})

describe('Postgres run store', () => {
  runStoreContract(fn => withRollback(handle.db, tx => fn(createRunStore(tx))))
})
