import { runMigrateShared } from './migrate-shared.ts'

process.exitCode = await runMigrateShared({ env: process.env })
