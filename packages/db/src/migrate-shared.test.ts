import { describe, expect, test } from 'vitest'
import type { MigrateOptions } from './migrate.ts'
import {
  preflightProblems,
  runMigrateShared,
  SHARED_ENV_FILE,
  type GitState,
} from './migrate-shared.ts'

const clean: GitState = { branch: 'main', dirty: false, ahead: 0, behind: 0 }

describe('preflightProblems', () => {
  test('a clean main that matches origin/main has no problems', () => {
    expect(preflightProblems(clean)).toEqual([])
  })

  test('names every problem at once', () => {
    expect(
      preflightProblems({ branch: 'feat/x', dirty: true, ahead: 2, behind: 1 }),
    ).toEqual([
      'on branch "feat/x", not main',
      'the working tree has uncommitted changes',
      'main is 1 commit(s) behind origin/main',
      'main is 2 commit(s) ahead of origin/main',
    ])
  })
})

describe('runMigrateShared', () => {
  function setup(state: GitState) {
    const calls: MigrateOptions[] = []
    const errors: string[] = []
    const options = {
      env: { DATABASE_URL: 'postgres://poe2:poe2@localhost:5432/poe2_dev' },
      root: '/repo',
      readGit: () => Promise.resolve(state),
      migrate: (o: MigrateOptions) => {
        calls.push(o)
        return Promise.resolve(0)
      },
      stderr: (m: string) => errors.push(m),
    }
    return { calls, errors, options }
  }

  test('refuses to migrate from a branch and never calls the migrator', async () => {
    const { calls, errors, options } = setup({ ...clean, branch: 'feat/x' })
    expect(await runMigrateShared(options)).toBe(1)
    expect(calls).toEqual([])
    expect(errors[0]).toContain('refusing to migrate the shared database')
    expect(errors[0]).toContain('on branch "feat/x", not main')
  })

  test('refuses when main is behind origin/main', async () => {
    const { calls, options } = setup({ ...clean, behind: 3 })
    expect(await runMigrateShared(options)).toBe(1)
    expect(calls).toEqual([])
  })

  test('on a clean main, migrates with the shared env file and drops a DATABASE_URL from the shell', async () => {
    const { calls, options } = setup(clean)
    expect(await runMigrateShared(options)).toBe(0)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.env.ENV_FILE).toBe(SHARED_ENV_FILE)
    expect(calls[0]?.env.DATABASE_URL).toBeUndefined()
    expect(calls[0]?.root).toBe('/repo')
    expect(calls[0]?.shared).toBe(true)
  })

  test('reports a git failure and exits 1', async () => {
    const { calls, errors, options } = setup(clean)
    options.readGit = () => Promise.reject(new Error('not a git repository'))
    expect(await runMigrateShared(options)).toBe(1)
    expect(calls).toEqual([])
    expect(errors[0]).toContain('not a git repository')
  })
})
