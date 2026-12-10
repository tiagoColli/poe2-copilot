import { describe, expect, test } from 'vitest'
import {
  createBudget,
  NOT_RUN_CEILING,
  NOT_RUN_UNKNOWN_COST,
  runWithin,
} from './budget.ts'

const cases = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]

describe('budget', () => {
  test('stops the run when the cost ceiling is passed and lists the cases not run', async () => {
    const ran: string[] = []
    const { notRun } = await runWithin(createBudget(1), cases, item => {
      ran.push(item.id)
      return Promise.resolve(0.6)
    })
    expect(ran).toEqual(['a', 'b'])
    expect(notRun).toEqual([{ id: 'c', reason: NOT_RUN_CEILING }])
  })

  test('a ceiling not reached runs every case', async () => {
    const { notRun } = await runWithin(createBudget(10), cases, () =>
      Promise.resolve(0.6),
    )
    expect(notRun).toEqual([])
  })

  test('chat and judge cost both count', async () => {
    const budget = createBudget(1)
    const { notRun } = await runWithin(budget, cases, () =>
      Promise.resolve(0.4 + 0.7),
    )
    expect(budget.total()).toBeCloseTo(1.1)
    expect(notRun.map(item => item.id)).toEqual(['b', 'c'])
  })

  test('a case whose cost is unknown stops the run: the ceiling cannot be trusted', async () => {
    const budget = createBudget(10)
    const { notRun } = await runWithin(budget, cases, item => {
      if (item.id === 'a') budget.markUnknown()
      return Promise.resolve(0)
    })
    expect(budget.hasUnknown()).toBe(true)
    expect(notRun).toEqual([
      { id: 'b', reason: NOT_RUN_UNKNOWN_COST },
      { id: 'c', reason: NOT_RUN_UNKNOWN_COST },
    ])
  })
})
