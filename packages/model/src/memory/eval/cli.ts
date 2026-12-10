import { runMemoryEval } from './command.ts'

process.exitCode = await runMemoryEval({
  argv: process.argv.slice(2),
  env: process.env,
})
