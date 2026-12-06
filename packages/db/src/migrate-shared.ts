import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { findRepoRoot } from '@poe2/core'
import { runMigrate, SHARED_ENV_FILE, type MigrateOptions } from './migrate.ts'

const run = promisify(execFile)

export { SHARED_ENV_FILE }

export type GitState = {
  branch: string
  dirty: boolean
  ahead: number
  behind: number
}

export function preflightProblems(state: GitState): string[] {
  const problems: string[] = []
  if (state.branch !== 'main') {
    problems.push(`on branch "${state.branch}", not main`)
  }
  if (state.dirty) problems.push('the working tree has uncommitted changes')
  if (state.behind > 0) {
    problems.push(
      `main is ${String(state.behind)} commit(s) behind origin/main`,
    )
  }
  if (state.ahead > 0) {
    problems.push(
      `main is ${String(state.ahead)} commit(s) ahead of origin/main`,
    )
  }
  return problems
}

async function git(root: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd: root })
  return stdout.trim()
}

export async function readGitState(root: string): Promise<GitState> {
  await git(root, 'fetch', '--quiet', 'origin', 'main')
  const branch = await git(root, 'rev-parse', '--abbrev-ref', 'HEAD')
  const dirty = (await git(root, 'status', '--porcelain')) !== ''
  const counts = await git(
    root,
    'rev-list',
    '--left-right',
    '--count',
    'HEAD...origin/main',
  )
  const [ahead = 0, behind = 0] = counts.split(/\s+/).map(Number)
  return { branch, dirty, ahead, behind }
}

export type MigrateSharedOptions = {
  env: Record<string, string | undefined>
  root?: string | undefined
  readGit?: (root: string) => Promise<GitState>
  migrate?: (options: MigrateOptions) => Promise<number>
  stderr?: (message: string) => void
}

export async function runMigrateShared({
  env,
  root = findRepoRoot(),
  readGit = readGitState,
  migrate = runMigrate,
  stderr = console.error,
}: MigrateSharedOptions): Promise<number> {
  if (root === undefined) {
    stderr('repo root not found')
    return 1
  }
  let problems: string[]
  try {
    problems = preflightProblems(await readGit(root))
  } catch (error) {
    stderr(`cannot read the git state: ${String(error)}`)
    return 1
  }
  if (problems.length > 0) {
    stderr(
      'refusing to migrate the shared database: ' +
        `${problems.join('; ')}. Migrate it only from an up-to-date, clean main.`,
    )
    return 1
  }
  return migrate({
    env: { ...env, ENV_FILE: SHARED_ENV_FILE, DATABASE_URL: undefined },
    root,
    stderr,
    shared: true,
  })
}
