import { runAddPatchNote } from './paste-command.ts'

process.exitCode = await runAddPatchNote({
  argv: process.argv.slice(2),
  env: process.env,
})
