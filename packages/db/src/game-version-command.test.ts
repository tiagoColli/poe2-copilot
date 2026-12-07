import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findRepoRoot } from '@poe2/core'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import {
  parseSetArgs,
  runSetGameVersion,
  UsageError,
} from './game-version-command.ts'

describe('parseSetArgs', () => {
  test.each([
    {
      argv: ['1.0.0', '2026-12-11T19:00:00Z'],
      releasedAt: '2026-12-11T19:00:00.000Z',
    },
    { argv: ['1.0', '2026-12-11'], releasedAt: '2026-12-11T00:00:00.000Z' },
    {
      argv: ['1.0.0', '2026-12-11T19:00:00+01:00'],
      releasedAt: '2026-12-11T18:00:00.000Z',
    },
    {
      argv: ['0.5.5h', '2026-12-11'],
      releasedAt: '2026-12-11T00:00:00.000Z',
    },
  ])('reads $argv', ({ argv, releasedAt }) => {
    const parsed = parseSetArgs(argv)
    expect(parsed.label).toBe(argv[0])
    expect(parsed.releasedAt.toISOString()).toBe(releasedAt)
  })

  test.each([
    [['1.0.0', '2026-12-11T19:00:00']],
    [['1.0.0', '2026-13-45']],
    [['1.0.0', '2026-02-31']],
    [['1.0.0', '2026-02-29T10:00:00Z']],
    [['1.0.0', '2026-04-31T23:00:00+01:00']],
    [['1.0.0', 'tomorrow']],
    [['1.0.0']],
    [[]],
    [['1.0.0', '2026-12-11', 'extra']],
  ])('refuses %j with a usage error', argv => {
    expect(() => parseSetArgs(argv)).toThrow(UsageError)
  })
})

describe('runSetGameVersion', () => {
  let root: string
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'poe2-game-version-'))
  })
  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
  })

  async function run(argv: string[]) {
    const errors: string[] = []
    const code = await runSetGameVersion({
      argv,
      env: {
        NODE_ENV: 'test',
        DATABASE_URL: 'postgres://poe2:pw-set-41@127.0.0.1:9/none',
      },
      root,
      stderr: message => errors.push(message),
    })
    return { code, errors }
  }

  test('a date without a time zone prints the usage and exits 1', async () => {
    const { code, errors } = await run(['1.0.0', '2026-12-11T19:00:00'])
    expect(code).toBe(1)
    expect(errors.join('\n')).toContain(
      'usage: pnpm game-version:set <label> <date>',
    )
  })

  test('a letter label exits 1 with the reason on stderr and no password', async () => {
    const { code, errors } = await run(['0.5.5h', '2026-12-11'])
    expect(code).toBe(1)
    expect(errors.join('\n')).toContain('"0.5.5h" is a letter')
    expect(errors.join('\n')).not.toContain('pw-set-41')
  })
})

describe('scripts', () => {
  const repo = findRepoRoot()
  if (repo === undefined) throw new Error('repo root not found')
  const scripts = (path: string) =>
    (
      JSON.parse(readFileSync(join(repo, path), 'utf8')) as {
        scripts: Record<string, string>
      }
    ).scripts

  test('the root game-version:set script runs the db CLI', () => {
    expect(scripts('package.json')['game-version:set']).toBe(
      'pnpm --filter @poe2/db game-version',
    )
    expect(scripts('packages/db/package.json')['game-version']).toBe(
      'node src/game-version-cli.ts',
    )
  })
})
