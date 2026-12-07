import { runRecord } from './record.ts'
import { repoeRecordEntries } from './repoe-fixtures.ts'

process.exitCode = await runRecord({
  env: process.env,
  entries: repoeRecordEntries(),
})
