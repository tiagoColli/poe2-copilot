import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { jobs } from './index.ts'
import { checkDisabledJobs } from './runner.ts'

const flyToml = readFileSync(
  join(import.meta.dirname, '..', '..', '..', 'fly.toml'),
  'utf8',
)

describe('fly.toml', () => {
  test('every name in fly.toml JOBS_DISABLED is a shipped job', () => {
    const value = /^\s*JOBS_DISABLED\s*=\s*'([^']*)'/m.exec(flyToml)?.[1]
    expect(value).toBeTruthy()
    const names = (value ?? '').split(',').map(name => name.trim())
    expect(names).toContain('patch-notes-paste')
    expect(() => {
      checkDisabledJobs(jobs, names)
    }).not.toThrow()
  })
})
