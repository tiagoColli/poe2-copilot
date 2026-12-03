import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['{test,packages,apps}/**/*.int.test.ts'],
    globalSetup: ['test/integration/global-setup.ts'],
  },
})
