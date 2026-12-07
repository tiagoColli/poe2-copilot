import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseEnv } from 'node:util'
import { ConfigError } from './config.ts'

export function findRepoRoot(
  from: string = import.meta.dirname,
): string | undefined {
  let dir = resolve(from)
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

function errorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

function envFileError(path: string, code: unknown): ConfigError {
  return new ConfigError(
    code === 'ENOENT'
      ? `ENV_FILE: file not found: ${path}`
      : `ENV_FILE: cannot read ${path} (${String(code)})`,
  )
}

export function loadEnvFile(
  env: Record<string, string | undefined>,
  // null means "no repo root": undefined would fall back to the default
  root: string | null = findRepoRoot() ?? null,
): string | undefined {
  const envFile = env.ENV_FILE
  const explicit = envFile !== undefined && envFile !== ''
  let path: string
  if (explicit) {
    path = resolve(root ?? process.cwd(), envFile)
  } else if (root !== null) {
    path = join(root, '.env')
  } else {
    return undefined
  }

  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    const code = errorCode(error)
    if (explicit) throw envFileError(path, code)
    if (code === 'ENOENT') return undefined
    throw error
  }

  for (const [key, value] of Object.entries(parseEnv(text))) {
    if (env[key] === undefined || env[key] === '') env[key] = value
  }
  return path
}
