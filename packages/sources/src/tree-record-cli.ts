import { runRecord } from './record.ts'
import { treeRecordEntries } from './tree-fixtures.ts'

process.exitCode = await runRecord({
  env: process.env,
  entries: treeRecordEntries(),
})
