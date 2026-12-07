import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findRepoRoot } from '@poe2/core'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { UsageError } from './game-version-command.ts'
import { parseLeagueStartArgs, runSetLeagueStart } from './league-command.ts'

describe('parseLeagueStartArgs', () => {
  test('reads a name and an ISO timestamp', () => {
    expect(
      parseLeagueStartArgs(['Forbidden Rites', '2026-09-04T20:00:00Z']),
    ).toEqual({
      name: 'Forbidden Rites',
      startsAt: new Date('2026-09-04T20:00:00Z'),
    })
  })

  test('a date alone is 00:00 UTC', () => {
    expect(
      parseLeagueStartArgs(['Runes of Aldur', '2026-05-29']).startsAt,
    ).toEqual(new Date('2026-05-29T00:00:00Z'))
  })

  test('a time with no zone is refused', () => {
    expect(() => parseLeagueStartArgs(['X', '2026-09-04T20:00'])).toThrow(
      /not a date with a time zone/,
    )
  })

  test.each([[[]], [['Forbidden Rites']], [['A', '2026-09-04', 'extra']]])(
    'refuses %j with a usage error',
    argv => {
      expect(() => parseLeagueStartArgs(argv)).toThrow(UsageError)
    },
  )
})

describe('runSetLeagueStart', () => {
  let root: string
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'poe2-league-'))
  })
  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
  })

  async function run(argv: string[]) {
    const errors: string[] = []
    const code = await runSetLeagueStart({
      argv,
      env: {
        NODE_ENV: 'test',
        DATABASE_URL: 'postgres://poe2:pw-league-77@127.0.0.1:9/none',
      },
      root,
      stderr: message => errors.push(message),
    })
    return { code, errors }
  }

  test.each([[[]], [['Forbidden Rites']]])(
    '%j prints the usage and exits 1 without a database',
    async argv => {
      const { code, errors } = await run(argv)
      expect(code).toBe(1)
      expect(errors.join('\n')).toContain(
        'usage: pnpm league:set-start <name> <date>',
      )
      expect(errors.join('\n')).not.toContain('ECONNREFUSED')
    },
  )

  test('an unreachable database exits 1 with no password on stderr', async () => {
    const { code, errors } = await run(['Forbidden Rites', '2026-09-04'])
    expect(code).toBe(1)
    expect(errors.join('\n')).not.toBe('')
    expect(errors.join('\n')).not.toContain('pw-league-77')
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

  test('the root league:set-start script runs the db CLI', () => {
    expect(scripts('package.json')['league:set-start']).toBe(
      'pnpm --filter @poe2/db league',
    )
    expect(scripts('packages/db/package.json')['league']).toBe(
      'node src/league-cli.ts',
    )
  })
})
