import { runBackfillCli } from './cli.ts'

process.exitCode = await runBackfillCli({
  env: process.env,
  argv: process.argv.slice(2),
})
