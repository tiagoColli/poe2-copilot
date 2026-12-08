import { runRecord } from './record.ts'
import { trade2DataRecordEntries } from './trade2-data-fixtures.ts'

process.exitCode = await runRecord({
  env: process.env,
  entries: trade2DataRecordEntries(),
})
