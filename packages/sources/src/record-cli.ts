import { recordList } from './fixtures.ts'
import { runRecord } from './record.ts'

process.exitCode = await runRecord({ env: process.env, entries: recordList })
