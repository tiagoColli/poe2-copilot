import { globSync } from 'node:fs'
import { dirname } from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'

// One project per workspace package. `*.int.test.ts` needs Docker Postgres and
// runs only through `pnpm test:integration`.
const packageDirs = globSync('{packages,apps}/*/package.json', {
  cwd: import.meta.dirname,
}).map(file => dirname(file).replaceAll('\\', '/'))

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, '**/*.int.test.ts'],
    projects: [
      ...packageDirs.map(dir => ({
        extends: true,
        test: { name: dir, root: dir },
      })),
      {
        extends: true,
        test: {
          name: 'agent',
          root: import.meta.dirname,
          include: ['test/agent/**/*.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'workspace',
          root: import.meta.dirname,
          include: ['test/workspace/**/*.test.ts'],
        },
      },
    ],
  },
})
