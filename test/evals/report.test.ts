import { describe, expect, test } from 'vitest'
import { format, redReasons, summarise, type CaseRun } from './report.ts'

const run = (
  id: string,
  results: CaseRun['results'],
  extra: Partial<CaseRun> = {},
): CaseRun => ({ id, results, chatCost: 0, judgeCost: 0, ...extra })

describe('summarise', () => {
  test('prints a pass rate per check and the cost', () => {
    const pass = [
      { check: 'numbers', pass: true },
      { check: 'origins', pass: true },
    ]
    const runs = [
      run('a', pass, { chatCost: 0.01 }),
      run('b', pass),
      run('c', pass),
      run('d', [
        { check: 'numbers', pass: false, detail: 'missing 20' },
        { check: 'origins', pass: true },
      ]),
    ]
    const text = format(summarise(runs))
    expect(text).toContain('numbers: 3/4 75%')
    expect(text).toContain('origins: 4/4 100%')
    expect(text).toContain('d numbers missing 20')
    expect(text).toContain('total $0.0100')
  })

  test('a judge case has its own row, apart from a code check', () => {
    const summary = summarise([
      run('a', [{ check: 'answer', pass: false, judge: true }]),
      run('b', [{ check: 'answer', pass: true }]),
    ])
    expect(summary.rows.map(row => row.check)).toEqual([
      'answer (judge)',
      'answer',
    ])
    expect(summary.rows[1]?.rate).toBe(1)
  })

  test('a harness error is listed as not run, not as a failed check', () => {
    const summary = summarise([
      run('a', [], { error: 'model down' }),
      run('b', [], { notRun: 'not run: cost ceiling' }),
    ])
    expect(summary.rows).toEqual([])
    expect(summary.failures).toEqual([])
    expect(summary.notRun).toEqual([
      { id: 'a', reason: 'error: model down' },
      { id: 'b', reason: 'not run: cost ceiling' },
    ])
  })

  test('chat and judge cost are summed apart', () => {
    const summary = summarise([
      run('a', [], { chatCost: 0.1, judgeCost: 0.02 }),
      run('b', [], { chatCost: 0.2 }),
    ])
    expect(summary.chatCost).toBeCloseTo(0.3)
    expect(summary.judgeCost).toBeCloseTo(0.02)
    expect(summary.totalCost).toBeCloseTo(0.32)
  })

  test('a check with no runs prints a dash, with no division', () => {
    const text = format({
      rows: [{ check: 'x', passed: 0, total: 0, rate: null, judge: false }],
      failures: [],
      notRun: [],
      costUnknown: [],
      chatCost: 0,
      judgeCost: 0,
      totalCost: 0,
    })
    expect(text).toContain('x: -')
  })

  test('a run is red for a failed check, a case not run or an unknown cost, and green otherwise', () => {
    const pass = [{ check: 'x', pass: true }]
    expect(redReasons(summarise([run('a', pass)]))).toEqual([])
    expect(
      redReasons(summarise([run('a', [{ check: 'x', pass: false }])])),
    ).toEqual(['1 check(s) failed'])
    expect(redReasons(summarise([run('a', [], { error: 'down' })]))).toEqual([
      '1 case(s) did not run',
    ])
    const unknown = summarise([run('a', pass, { costUnknown: true })])
    expect(redReasons(unknown)).toEqual(['1 case(s) had an unknown cost'])
    expect(format(unknown)).toContain('Cost unknown')
  })
})
