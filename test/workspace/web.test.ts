import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, test } from 'vitest'
import { loadConfig } from '@poe2/core'
import { parse } from 'yaml'
import config, { splitProjects } from '../../vitest.config.ts'

const root = join(import.meta.dirname, '..', '..')
const web = join(root, 'apps/web')

type Pkg = {
  name?: string
  private?: boolean
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

const pkg = (): Pkg =>
  JSON.parse(readFileSync(join(web, 'package.json'), 'utf8')) as Pkg

/** Workspace links are not versions, so they pass as well as exact versions. */
function isPinned(spec: string): boolean {
  return /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(spec) || /^workspace:/.test(spec)
}

function tsconfig(file: string): {
  extends?: string
  compilerOptions?: { lib?: string[]; jsx?: string }
} {
  const read = ts.readConfigFile(file, path => ts.sys.readFile(path))
  return read.config as ReturnType<typeof tsconfig>
}

describe('apps/web package', () => {
  test('declares the stack as devDependencies', () => {
    const found = pkg()
    expect(found.name).toBe('@poe2/web')
    expect(found.private).toBe(true)
    expect(found.dependencies).toBeUndefined()
    expect(Object.keys(found.devDependencies ?? {})).toEqual(
      expect.arrayContaining([
        'vite',
        'react',
        'react-dom',
        'tailwindcss',
        '@tailwindcss/vite',
        '@tanstack/react-router',
        '@tanstack/react-query',
        '@vitejs/plugin-react',
        'shadcn',
        'vitest',
      ]),
    )
  })

  test('pins every dependency to an exact version', () => {
    for (const [name, spec] of Object.entries(pkg().devDependencies ?? {})) {
      expect(isPinned(spec), `${name}@${spec}`).toBe(true)
    }
  })

  test.each([
    ['1.2.3', true],
    ['1.2.3-beta.1', true],
    ['workspace:*', true],
    ['^1.2.3', false],
    ['~1.2.3', false],
    ['latest', false],
    ['>=1', false],
    ['npm:foo@^1', false],
  ])('isPinned(%s) is %s', (spec, expected) => {
    expect(isPinned(spec)).toBe(expected)
  })

  test('has a shadcn config', () => {
    expect(existsSync(join(web, 'components.json'))).toBe(true)
  })
})

describe('apps/web tsconfig', () => {
  test('gives the web app DOM and JSX and leaves the base without them', () => {
    const app = tsconfig(join(web, 'tsconfig.app.json'))
    const node = tsconfig(join(web, 'tsconfig.node.json'))
    const base = tsconfig(join(root, 'tsconfig.base.json'))
    expect(app.extends).toBe('../../tsconfig.base.json')
    expect(node.extends).toBe('../../tsconfig.base.json')
    expect(app.compilerOptions?.lib?.map(lib => lib.toUpperCase())).toContain(
      'DOM',
    )
    expect(app.compilerOptions?.jsx).toBeTypeOf('string')
    expect(base.compilerOptions?.lib).toBeUndefined()
    expect(base.compilerOptions?.jsx).toBeUndefined()
  })
})

describe('web dev proxy', () => {
  test('the web dev proxy default is the chat default port', () => {
    const text = readFileSync(join(web, 'vite.config.ts'), 'utf8')
    const port = /DEFAULT_CHAT_PORT\s*=\s*(\d+)/.exec(text)?.[1]
    expect(Number(port)).toBe(loadConfig({ HTTP_CONTACT: 'a@b.co' }).CHAT_PORT)
  })
})

describe('CI', () => {
  type Step = { run?: string; if?: string }
  const workflow = parse(
    readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'),
  ) as {
    jobs: {
      check: {
        strategy: { matrix: { os: string[] } }
        steps: Step[]
      }
    }
  }
  const { steps, strategy } = workflow.jobs.check

  test('CI builds the web app on Ubuntu and Windows', () => {
    expect(strategy.matrix.os).toEqual(
      expect.arrayContaining(['ubuntu-latest', 'windows-latest']),
    )
    const build = steps.find(step => step.run === 'pnpm web:build')
    expect(build).toBeDefined()
    expect(build?.if).toBeUndefined()
  })

  test('builds the image on Linux only', () => {
    const docker = steps.find(step => step.run?.startsWith('docker build'))
    expect(docker?.if).toBe("runner.os == 'Linux'")
  })

  test('checks the generated route tree is committed', () => {
    expect(steps.some(step => step.run?.includes('routeTree.gen.ts'))).toBe(
      true,
    )
  })
})

describe('vitest projects', () => {
  test('the root vitest config runs the web project', () => {
    const projects = (
      config as {
        test?: { projects?: (string | { test?: { name?: string } })[] }
      }
    ).test?.projects
    expect(projects).toContain('apps/web')
  })

  test('picks path projects from the repo root, not the cwd', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'projects-'))
    mkdirSync(join(fixture, 'with'))
    mkdirSync(join(fixture, 'without'))
    writeFileSync(join(fixture, 'with/vite.config.ts'), 'export default {}')
    const before = process.cwd()
    const first = splitProjects(fixture, ['with', 'without'])
    process.chdir(join(root, 'packages'))
    try {
      expect(splitProjects(fixture, ['with', 'without'])).toEqual(first)
    } finally {
      process.chdir(before)
    }
    expect(first).toEqual({ paths: ['with'], inline: ['without'] })
  })
})
