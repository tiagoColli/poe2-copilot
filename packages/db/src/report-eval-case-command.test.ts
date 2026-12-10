import { describe, expect, test, vi } from 'vitest'
import type { MarkResult } from './chat/reports.ts'
import { reportEvalCaseCommand } from './report-eval-case-command.ts'

const ID = '0195f8a0-0000-7000-8000-000000000001'

function setup(found = true) {
  const markReportEvalCase = vi.fn((): Promise<MarkResult> =>
    Promise.resolve(
      found ? { found: true, report: {} as never } : { found: false },
    ),
  )
  const out: string[] = []
  const err: string[] = []
  const run = (argv: string[]) =>
    reportEvalCaseCommand({
      argv,
      system: { markReportEvalCase },
      stdout: m => out.push(m),
      stderr: m => err.push(m),
    })
  return { markReportEvalCase, out, err, run }
}

describe('report:eval-case', () => {
  test('marks a report with a case id', async () => {
    const { markReportEvalCase, out, run } = setup()
    expect(await run([ID, 'kb-reported-12'])).toBe(0)
    expect(markReportEvalCase).toHaveBeenCalledWith(ID, 'kb-reported-12')
    expect(out.join()).toContain('kb-reported-12')
  })

  test('--clear clears the mark', async () => {
    const { markReportEvalCase, run } = setup()
    expect(await run([ID, '--clear'])).toBe(0)
    expect(markReportEvalCase).toHaveBeenCalledWith(ID, null)
  })

  test.each(['kb-q1', 'e1-05:q1', 'report:abc'])('accepts %s', async caseId => {
    const { run } = setup()
    expect(await run([ID, caseId])).toBe(0)
  })

  test.each([
    ['capitals', 'KB-q1'],
    ['a space', 'kb q1'],
    ['65 characters', 'a'.repeat(65)],
  ])('refuses an id with %s and writes nothing', async (_name, caseId) => {
    const { markReportEvalCase, err, run } = setup()
    expect(await run([ID, caseId])).toBe(1)
    expect(markReportEvalCase).not.toHaveBeenCalled()
    expect(err.join()).toContain('usage')
  })

  test('refuses missing arguments, a case id with --clear and extra arguments', async () => {
    const { markReportEvalCase, run } = setup()
    expect(await run([])).toBe(1)
    expect(await run([ID])).toBe(1)
    expect(await run([ID, 'kb-q1', '--clear'])).toBe(1)
    expect(await run([ID, 'kb-q1', 'extra'])).toBe(1)
    expect(markReportEvalCase).not.toHaveBeenCalled()
  })

  test('an unknown report exits 1', async () => {
    const { err, run } = setup(false)
    expect(await run([ID, 'kb-q1'])).toBe(1)
    expect(err.join()).toContain(ID)
  })

  test('the usage names the shared database', async () => {
    const { err, run } = setup()
    await run([])
    expect(err.join()).toContain('ENV_FILE=.env.shared')
  })
})
