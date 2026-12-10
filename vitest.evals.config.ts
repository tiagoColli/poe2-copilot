import { defineConfig } from 'vitest/config'

// The evals call the real model, so they run only here, through `pnpm evals`.
// The normal config never includes `*.eval.ts`: its default include is
// `*.test.ts` and `*.spec.ts`.
export default defineConfig({
  test: {
    include: ['test/evals/**/*.eval.ts'],
    globalSetup: ['test/evals/global-setup.ts'],
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
})
