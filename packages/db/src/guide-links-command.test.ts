import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findRepoRoot } from '@poe2/core'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { UsageError } from './game-version-command.ts'
import {
  MAX_GUIDE_LINK_FILE_BYTES,
  parseGuideLinkArgs,
  problemPath,
  runImportGuideLinks,
} from './guide-links-command.ts'

const PASSWORD = 'pw-guides-41'

let root: string
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'poe2-guide-links-'))
})
afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

function file(name: string, content: string | Buffer): string {
  writeFileSync(join(root, name), content)
  return name
}

async function run(argv: string[]) {
  const errors: string[] = []
  const code = await runImportGuideLinks({
    argv,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: `postgres://poe2:${PASSWORD}@127.0.0.1:9/none`,
    },
    root,
    cwd: root,
    stderr: message => errors.push(message),
  })
  return { code, stderr: errors.join('\n') }
}

const valid = JSON.stringify({
  links: [
    {
      url: 'https://guides.example.com/a',
      title: 'A guide',
      guideType: 'build',
    },
  ],
})

describe('parseGuideLinkArgs', () => {
  test('reads a file and the two flags', () => {
    expect(parseGuideLinkArgs(['list.json'])).toEqual({
      file: 'list.json',
      reviewed: false,
      check: false,
    })
    expect(parseGuideLinkArgs(['--reviewed', 'list.json', '--check'])).toEqual({
      file: 'list.json',
      reviewed: true,
      check: true,
    })
  })

  test.each([[[]], [['a.json', 'b.json']], [['a.json', '--reviwed']]])(
    'refuses %j with a usage error',
    argv => {
      expect(() => parseGuideLinkArgs(argv)).toThrow(UsageError)
    },
  )
})

describe('runImportGuideLinks before the database', () => {
  test('M1 no argument prints the usage and exits 1 without a database', async () => {
    const { code, stderr } = await run([])
    expect(code).toBe(1)
    expect(stderr).toContain('usage: pnpm guide-links:import <file>')
    expect(stderr).not.toContain('ECONNREFUSED')
  })

  test.each([[['a.json', 'b.json']], [['a.json', '--reviwed']]])(
    'M2 %j prints the usage and exits 1',
    async argv => {
      const { code, stderr } = await run(argv)
      expect(code).toBe(1)
      expect(stderr).toContain('usage: pnpm guide-links:import <file>')
    },
  )

  test('M3 a file that does not exist', async () => {
    const { code, stderr } = await run(['missing.json'])
    expect(code).toBe(1)
    expect(stderr).toBe('cannot read missing.json')
  })

  test('M4 a file over 1 MiB is refused before parsing', async () => {
    const name = file(
      'big.json',
      Buffer.alloc(MAX_GUIDE_LINK_FILE_BYTES + 1, 0x20),
    )
    const { code, stderr } = await run([name])
    expect(code).toBe(1)
    expect(stderr).toBe(`big.json is larger than 1048576 bytes`)
  })

  test('M5 a file that is not JSON is named, its content is not printed', async () => {
    const name = file('broken.json', '{"links": [ tok-secret-word')
    const { code, stderr } = await run([name])
    expect(code).toBe(1)
    expect(stderr).toBe('broken.json: not valid JSON')
    expect(stderr).not.toContain('tok-secret-word')
  })

  test('M6 schema problems are printed one per line and nothing is written', async () => {
    const name = file(
      'bad.json',
      JSON.stringify({
        links: [
          {
            url: 'https://guides.example.com/a',
            title: 'A',
            guideType: 'build',
            summary: 'copied text',
          },
          {
            url: 'https://guides.example.com/b',
            title: 'B',
            guideType: 'build',
            note: 'n'.repeat(281),
          },
        ],
      }),
    )
    const { code, stderr } = await run([name])
    expect(code).toBe(1)
    expect(stderr.split('\n')).toEqual([
      'bad.json: the list is refused',
      'links[0]: Unrecognized key: "summary"',
      expect.stringMatching(/^links\[1\]\.note: /),
    ])
    expect(stderr).not.toContain('ECONNREFUSED')
  })

  test('M6 more than 50 problems are cut with a count', async () => {
    const links = Array.from({ length: 60 }, (_, i) => ({
      url: `https://guides.example.com/${String(i)}`,
      title: 'T',
      guideType: 'nope',
    }))
    const { code, stderr } = await run([
      file('many.json', JSON.stringify({ links })),
    ])
    expect(code).toBe(1)
    const lines = stderr.split('\n')
    expect(lines).toHaveLength(52)
    expect(lines.at(-1)).toBe('…and 10 more')
  })

  test('problem paths read as the file does', () => {
    expect(problemPath(['links', 3, 'note'])).toBe('links[3].note')
    expect(problemPath(['links', 0])).toBe('links[0]')
    expect(problemPath(['links'])).toBe('links')
    expect(problemPath([])).toBe('list')
  })

  test('M10 an unreachable database exits 1 with no password on stderr', async () => {
    const { code, stderr } = await run([file('ok.json', valid)])
    expect(code).toBe(1)
    expect(stderr).not.toBe('')
    expect(stderr).not.toContain(PASSWORD)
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

  test('M12 the root guide-links:import script runs the db CLI', () => {
    expect(scripts('package.json')['guide-links:import']).toBe(
      'pnpm --filter @poe2/db guide-links',
    )
    expect(scripts('packages/db/package.json')['guide-links']).toBe(
      'node src/guide-links-cli.ts',
    )
  })
})
