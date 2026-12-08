import { recordList } from './fixtures.ts'
import { errorText } from './errors.ts'
import { runRecord, selectEntries } from './record.ts'

try {
  const entries = selectEntries(recordList, process.argv.slice(2))
  process.exitCode = await runRecord({ env: process.env, entries })
} catch (error) {
  console.error(errorText(error))
  process.exitCode = 1
}
