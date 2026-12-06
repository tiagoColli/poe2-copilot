import { describe } from 'vitest'
import { createMemoryRunStore } from './memory-run-store.ts'
import { runStoreContract } from './run-store-contract.ts'

describe('memory run store', () => {
  runStoreContract(fn => fn(createMemoryRunStore()))
})
