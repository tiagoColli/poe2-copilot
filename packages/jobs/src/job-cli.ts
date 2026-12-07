import { runJobCommand } from './job-command.ts'

process.exitCode = await runJobCommand({
  argv: process.argv.slice(2),
  env: process.env,
})
