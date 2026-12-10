import { runReportEvalCase } from './report-eval-case-command.ts'

process.exitCode = await runReportEvalCase({
  argv: process.argv.slice(2),
  env: process.env,
})
