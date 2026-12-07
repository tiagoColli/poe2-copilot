import { runSetGameVersion } from './game-version-command.ts'

process.exitCode = await runSetGameVersion({
  argv: process.argv.slice(2),
  env: process.env,
})
