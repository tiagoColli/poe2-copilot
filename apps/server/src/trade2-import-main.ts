import { runTrade2Import } from './trade2-import.ts'

process.exitCode = await runTrade2Import({
  env: process.env,
  argv: process.argv.slice(2),
})
