import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { CapturedCall } from './fetch.ts'

const SPIKE_DIR = fileURLToPath(new URL('..', import.meta.url))

/** Where evidence is written and read: `SPIKE_OUT`, else the spike's `out/`. */
export function outDir(): string {
  return process.env.SPIKE_OUT ?? join(SPIKE_DIR, 'out')
}

export const fixturesDir = join(SPIKE_DIR, 'fixtures')

export type Versions = { ai: string; provider: string; node: string }

function installedVersion(specifier: string): string {
  let dir = fileURLToPath(new URL('.', import.meta.resolve(specifier)))
  for (;;) {
    const file = join(dir, 'package.json')
    if (existsSync(file)) {
      const pkg = JSON.parse(readFileSync(file, 'utf8')) as {
        name?: string
        version?: string
      }
      if (pkg.name === specifier && pkg.version) return pkg.version
    }
    const parent = join(dir, '..')
    if (parent === dir) throw new Error(`no package.json for ${specifier}`)
    dir = parent
  }
}

/** The versions the spike actually ran with. */
export function versions(): Versions {
  return {
    ai: installedVersion('ai'),
    provider: installedVersion('@openrouter/ai-sdk-provider'),
    node: process.version,
  }
}

export type Evidence = {
  experiment: string
  runAt: string
  model: string
  versions: Versions
  settings: Record<string, unknown>
  steps: unknown[]
  calls: Omit<CapturedCall, 'done'>[]
  findings: Record<string, unknown>
}

export async function writeEvidence(evidence: Evidence): Promise<string> {
  const dir = outDir()
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${evidence.experiment}.json`)
  await writeFile(file, `${JSON.stringify(evidence, null, 2)}\n`)
  return file
}

export function readEvidence(experiment: string): Evidence | undefined {
  const file = join(outDir(), `${experiment}.json`)
  if (!existsSync(file)) return undefined
  return JSON.parse(readFileSync(file, 'utf8')) as Evidence
}

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name))
}

/** Every file the spike saved: evidence and recordings. */
export function savedFiles(): string[] {
  return [...filesUnder(outDir()), ...filesUnder(fixturesDir)]
}
