import { join } from 'node:path'
import { runRecord } from '@poe2/sources/testing'
import { pinEntries } from './entries.ts'

process.exitCode = await runRecord({
  env: process.env,
  entries: pinEntries,
  dir: join(import.meta.dirname, '..', '..', 'fixtures'),
})
