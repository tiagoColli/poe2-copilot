import { execFileSync } from 'node:child_process'
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

const root = join(import.meta.dirname, '..', '..')

describe('the evals stay out of CI', () => {
  test('no workflow runs the evals', () => {
    const workflows = globSync('.github/workflows/*.yml', { cwd: root })
    expect(workflows.length).toBeGreaterThan(0)
    for (const file of workflows) {
      const text = readFileSync(join(root, file), 'utf8')
      expect(text, file).not.toMatch(/pnpm (run )?evals\b/)
      expect(text, file).not.toContain('vitest.evals.config')
    }
  })

  test('the normal vitest run never lists an eval file', () => {
    const listed = execFileSync(
      'pnpm',
      ['exec', 'vitest', 'list', '--filesOnly'],
      { cwd: root, encoding: 'utf8', shell: true },
    )
    expect(listed).not.toMatch(/\.eval\.ts/)
  }, 60_000)

  test('files under test/ import workspace code by package name', () => {
    const files = globSync('test/**/*.ts', { cwd: root })
    for (const file of files) {
      const text = readFileSync(join(root, file), 'utf8')
      expect(text, file).not.toMatch(/from '(\.\.\/)+(apps|packages)\//)
    }
  })
})
