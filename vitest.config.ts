import { existsSync, globSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'

// One project per workspace package. `*.int.test.ts` needs Docker Postgres and
// runs only through `pnpm test:integration`.
const packageDirs = globSync('{packages,apps}/*/package.json', {
  cwd: import.meta.dirname,
}).map(file => dirname(file).replaceAll('\\', '/'))

/**
 * A package with its own `vite.config.ts` is a path project (an inline project
 * does not read that file); the others stay inline. The check starts from the
 * repo root, never from the working directory.
 */
export function splitProjects(
  root: string,
  dirs: string[],
): { paths: string[]; inline: string[] } {
  const own = (dir: string) => existsSync(join(root, dir, 'vite.config.ts'))
  return { paths: dirs.filter(own), inline: dirs.filter(dir => !own(dir)) }
}

const { paths, inline } = splitProjects(import.meta.dirname, packageDirs)

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, '**/*.int.test.ts'],
    projects: [
      ...paths,
      ...inline.map(dir => ({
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
          name: 'evals',
          root: import.meta.dirname,
          include: ['test/evals/**/*.test.ts'],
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
