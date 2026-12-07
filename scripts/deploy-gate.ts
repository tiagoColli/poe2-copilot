/**
 * Refuses a deploy unless it runs on main, on main's current tip, and CI
 * passed on that commit. Run by the Deploy workflow before any `flyctl`.
 */
import { execFile } from 'node:child_process'
import { argv } from 'node:process'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)

export type DeployState = {
  ref: string
  sha: string
  mainSha: string
  /** Latest CI push run on `sha`: `''` while it runs, `undefined` if none. */
  ciConclusion: string | undefined
}

export function deployProblems(state: DeployState): string[] {
  const problems: string[] = []
  if (state.ref !== 'refs/heads/main') {
    problems.push(`deploys run only from main, not ${state.ref}`)
  }
  if (state.sha !== state.mainSha) {
    problems.push(
      `${state.sha} is not the tip of main (${state.mainSha}): dispatch a new run`,
    )
  }
  if (state.ciConclusion !== 'success') {
    problems.push(
      `CI has not passed on ${state.sha} (conclusion: ${state.ciConclusion || 'none yet'})`,
    )
  }
  return problems
}

async function gh(...args: string[]): Promise<string> {
  const { stdout } = await run('gh', args)
  return stdout.trim()
}

function required(name: string): string {
  const value = process.env[name]
  if (value === undefined || value === '') throw new Error(`${name} is not set`)
  return value
}

async function main(): Promise<number> {
  const repo = required('GITHUB_REPOSITORY')
  const sha = required('GITHUB_SHA')
  const mainSha = await gh('api', `repos/${repo}/commits/main`, '--jq', '.sha')
  const runs = JSON.parse(
    await gh(
      'run',
      'list',
      '--repo',
      repo,
      '--workflow',
      'ci.yml',
      '--commit',
      sha,
      '--event',
      'push',
      '--limit',
      '1',
      '--json',
      'conclusion',
    ),
  ) as { conclusion: string }[]
  const problems = deployProblems({
    ref: required('GITHUB_REF'),
    sha,
    mainSha,
    ciConclusion: runs[0]?.conclusion,
  })
  for (const problem of problems) console.error(`::error::${problem}`)
  return problems.length === 0 ? 0 : 1
}

if (argv[1] !== undefined && import.meta.url === pathToFileURL(argv[1]).href) {
  process.exitCode = await main()
}
