import { runSetLeagueStart } from './league-command.ts'

process.exitCode = await runSetLeagueStart({
  argv: process.argv.slice(2),
  env: process.env,
})
