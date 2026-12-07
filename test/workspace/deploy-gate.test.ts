import { describe, expect, test } from 'vitest'
import { deployProblems, type DeployState } from '../../scripts/deploy-gate.ts'

const sha = 'a'.repeat(40)
const ok: DeployState = {
  ref: 'refs/heads/main',
  sha,
  mainSha: sha,
  ciConclusion: 'success',
}

describe('deployProblems', () => {
  test('a main tip with green CI may deploy', () => {
    expect(deployProblems(ok)).toEqual([])
  })

  test('another branch is refused', () => {
    expect(deployProblems({ ...ok, ref: 'refs/heads/feat/x' })).toEqual([
      'deploys run only from main, not refs/heads/feat/x',
    ])
  })

  test('a commit that is no longer the main tip is refused (an old run re-run)', () => {
    expect(deployProblems({ ...ok, mainSha: 'b'.repeat(40) })).toEqual([
      `${sha} is not the tip of main (${'b'.repeat(40)}): dispatch a new run`,
    ])
  })

  test.each([
    ['failure', 'failure'],
    ['cancelled', 'cancelled'],
    ['still running', ''],
    ['no CI run', undefined],
  ])('CI that is %s is refused', (_, ciConclusion) => {
    expect(deployProblems({ ...ok, ciConclusion })).toEqual([
      `CI has not passed on ${sha} (conclusion: ${ciConclusion || 'none yet'})`,
    ])
  })

  test('every problem is reported', () => {
    expect(
      deployProblems({
        ref: 'refs/heads/x',
        sha,
        mainSha: 'b'.repeat(40),
        ciConclusion: 'failure',
      }),
    ).toHaveLength(3)
  })
})
