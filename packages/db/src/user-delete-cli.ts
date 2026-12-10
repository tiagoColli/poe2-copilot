import { runUserDelete } from './user-delete-command.ts'

process.exitCode = await runUserDelete({
  argv: process.argv.slice(2),
  env: process.env,
})
