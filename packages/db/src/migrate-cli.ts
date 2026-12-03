import { runMigrate } from './migrate.ts'

process.exitCode = await runMigrate({ env: process.env })
