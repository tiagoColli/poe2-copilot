import { runImportGuideLinks } from './guide-links-command.ts'

process.exitCode = await runImportGuideLinks({
  argv: process.argv.slice(2),
  env: process.env,
})
