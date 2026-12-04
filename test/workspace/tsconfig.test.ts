import { globSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, test } from 'vitest'

const root = join(import.meta.dirname, '..', '..')

const projects = globSync('{packages,apps}/*/tsconfig.json', { cwd: root })
  .map(file => dirname(file).replaceAll('\\', '/'))
  .sort()

const { references } = JSON.parse(
  readFileSync(join(root, 'tsconfig.json'), 'utf8'),
) as { references: { path: string }[] }

describe('root tsconfig references', () => {
  test('there is at least one workspace project', () => {
    expect(projects.length).toBeGreaterThanOrEqual(1)
  })

  test.each(projects)('%s is type-checked by tsc -b', project => {
    expect(references.map(reference => reference.path)).toContain(project)
  })
})
