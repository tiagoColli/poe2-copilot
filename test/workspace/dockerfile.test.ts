import { globSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { SKILLS_DIR } from '@poe2/tools'
import { describe, expect, test } from 'vitest'

const root = join(import.meta.dirname, '..', '..')
const dockerfile = readFileSync(join(root, 'Dockerfile'), 'utf8')

type Pkg = {
  name: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

const byName = new Map<string, { dir: string; pkg: Pkg }>(
  globSync('{packages,apps}/*/package.json', { cwd: root }).map(file => {
    const pkg = JSON.parse(readFileSync(join(root, file), 'utf8')) as Pkg
    return [pkg.name, { dir: dirname(file).replaceAll('\\', '/'), pkg }]
  }),
)

function workspaceLinks(deps: Record<string, string> = {}): string[] {
  return Object.entries(deps).flatMap(([name, spec]) =>
    spec.startsWith('workspace:') ? name : [],
  )
}

/** The workspace folders the image runs: the server and what it links. */
function shipped(): string[] {
  const seen = new Set<string>()
  const queue = ['@poe2/server']
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    if (seen.has(name)) continue
    seen.add(name)
    queue.push(...workspaceLinks(byName.get(name)?.pkg.dependencies))
  }
  return [...seen].flatMap(name => byName.get(name)?.dir ?? [])
}

/** The packages `apps/web` links, which its build stage needs the sources of. */
function webLinks(): string[] {
  const pkg = byName.get('@poe2/web')?.pkg
  return [
    ...workspaceLinks(pkg?.dependencies),
    ...workspaceLinks(pkg?.devDependencies),
  ].flatMap(name => byName.get(name)?.dir ?? [])
}

type Stage = { name: string | undefined; from: string; body: string }

const stages: Stage[] = dockerfile
  .split(/^FROM /m)
  .slice(1)
  .map(text => {
    const [header = '', ...rest] = text.split('\n')
    const [from = '', , name] = header.trim().split(/\s+/)
    return { name, from, body: rest.join('\n') }
  })

function stage(name: string): Stage {
  const found = stages.find(candidate => candidate.name === name)
  if (found === undefined) throw new Error(`no stage ${name}`)
  return found
}

/** A stage's instructions and those of the stages it builds on. */
function withParents(of: Stage): string {
  const parent = stages.find(candidate => candidate.name === of.from)
  return `${parent ? withParents(parent) : ''}\n${of.body}`
}

const last = stages.at(-1)

describe('Dockerfile', () => {
  test('the server package is part of the image', () => {
    expect(shipped()).toContain('apps/server')
  })

  test('copies every shipped package.json before the production install', () => {
    const text = withParents(stage('deps'))
    for (const dir of shipped()) {
      expect(text, dir).toContain(`COPY ${dir}/package.json ${dir}/`)
    }
    expect(stage('deps').body).toContain(
      'pnpm install --frozen-lockfile --prod',
    )
  })

  test('copies the sources of every shipped package in the final stage', () => {
    for (const dir of shipped()) {
      expect(last?.body, dir).toContain(`COPY ${dir}/src ${dir}/src`)
    }
  })

  test('builds the web app in its own stage with every input it needs', () => {
    const web = stage('web')
    const text = withParents(web)
    expect(web.body).toContain('pnpm --filter @poe2/web build')
    expect(text).toContain(
      'COPY package.json pnpm-lock.yaml pnpm-workspace.yaml',
    )
    expect(text).toContain('tsconfig.base.json')
    expect(text).toContain('COPY apps/web/package.json apps/web/')
    expect(web.body).toMatch(/^COPY apps\/web apps\/web$/m)
    for (const dir of shipped()) {
      expect(text, dir).toContain(`COPY ${dir}/package.json ${dir}/`)
    }
    for (const dir of webLinks()) {
      expect(web.body, dir).toContain(`COPY ${dir}/src ${dir}/src`)
    }
  })

  test('builds the web app in its own stage and ships only its dist', () => {
    expect(last?.body).toContain(
      'COPY --from=web /app/apps/web/dist apps/web/dist',
    )
    expect(last?.body).not.toMatch(/^COPY apps\/web\/src/m)
    expect(last?.body).not.toMatch(/^COPY apps\/web apps\/web$/m)
  })

  test('keeps the worker as the default command', () => {
    expect(last?.body).toContain(
      'CMD ["node", "apps/server/src/worker-main.ts"]',
    )
  })
})

function clean(path: string): string {
  return path.replace(/^\.\//, '').replace(/\/+$/, '')
}

/** Whether an instruction after the last FROM copies `dir`, or a folder above it, from the build context. */
function copiesFolder(text: string, dir: string): boolean {
  const body = text.split(/^FROM /m).at(-1) ?? ''
  return body
    .split(/\r?\n/)
    .filter(line => /^COPY\s/i.test(line))
    .some(line => {
      const words = line.trim().split(/\s+/).slice(1)
      if (words.some(word => word.startsWith('--from='))) return false
      const paths = words.filter(word => !word.startsWith('--'))
      return paths
        .slice(0, -1)
        .map(clean)
        .some(
          source =>
            source === '.' || dir === source || dir.startsWith(`${source}/`),
        )
    })
}

function globToRegExp(pattern: string): RegExp {
  const source = clean(pattern)
    .replace(/[.+^${}()|[\]\\]/g, String.raw`\$&`)
    .replaceAll('**/', '<deep>')
    .replaceAll('**', '.*')
    .replaceAll('*', '[^/]*')
    .replaceAll('<deep>', '(?:.*/)?')
  return new RegExp(`^${source}(?:/.*)?$`)
}

/** Whether a .dockerignore leaves `path` out of the build context (the last matching line wins). */
function ignored(ignoreText: string, path: string): boolean {
  let result = false
  for (const raw of ignoreText.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const negated = line.startsWith('!')
    if (globToRegExp(negated ? line.slice(1) : line).test(path)) {
      result = !negated
    }
  }
  return result
}

describe('Dockerfile: the skills', () => {
  test('the final stage copies the skills folder the loader reads', () => {
    expect(copiesFolder(dockerfile, SKILLS_DIR)).toBe(true)
  })

  test('a Dockerfile without that copy fails the check', () => {
    const without = dockerfile
      .split('\n')
      .filter(line => !line.includes(SKILLS_DIR))
      .join('\n')
    expect(copiesFolder(without, SKILLS_DIR)).toBe(false)
    expect(
      copiesFolder(
        'FROM a AS x\nCOPY agent/skills agent/skills\nFROM b\nRUN true',
        SKILLS_DIR,
      ),
    ).toBe(false)
    expect(
      copiesFolder(
        'FROM b\nCOPY --from=x agent/skills agent/skills',
        SKILLS_DIR,
      ),
    ).toBe(false)
  })

  test.each([
    'COPY --chown=node agent/skills agent/skills',
    'COPY ./agent/skills/ agent/skills/',
    'COPY agent agent',
    'COPY . .',
  ])(
    'a copy with flags, a leading ./, a trailing slash or a parent folder counts as copied (%s)',
    line => {
      expect(copiesFolder(`FROM b\n${line}`, SKILLS_DIR)).toBe(true)
    },
  )

  test('.dockerignore does not match agent/skills', () => {
    const ignore = readFileSync(join(root, '.dockerignore'), 'utf8')
    expect(ignored(ignore, SKILLS_DIR)).toBe(false)
    expect(ignored(ignore, `${SKILLS_DIR}/economy/SKILL.md`)).toBe(false)
    expect(ignored('agent\n', `${SKILLS_DIR}/economy/SKILL.md`)).toBe(true)
    expect(ignored('**/skills\n', SKILLS_DIR)).toBe(true)
    expect(ignored('agent\n!agent/skills\n', SKILLS_DIR)).toBe(false)
  })
})
