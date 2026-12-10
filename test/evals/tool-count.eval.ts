import { createRegistry, registry } from '@poe2/tools'
import { afterAll, describe, expect, test } from 'vitest'
import { createBudget, stopReason } from './budget.ts'
import { allCases } from './cases/index.ts'
import { expectedTools } from './checks/tools.ts'
import { withDecoys } from './decoys.ts'
import { createChatRunner, createEvalModel } from './loop.ts'
import { runOne } from './run-one.ts'
import { openTestDb } from './runtime.ts'
import { evalSettings } from './settings.ts'
import {
  comparisonProblems,
  formatComparison,
  type SizeRow,
} from './tool-count.ts'

// One pair of runs: the same cases offered 10 and then 30 tools, to compare
// the tool choice and what the longer list costs. Each size is its own test,
// so one real-model turn at a time runs inside the test timeout.
const SIZES = [10, 30] as const
const settings = evalSettings(process.env)
const model = createEvalModel(process.env)
const handle = openTestDb(process.env)
const budget = createBudget(settings.EVAL_MAX_COST_USD)
const withTools = allCases.filter(item => item.expectTools !== undefined)
const rows: SizeRow[] = []

afterAll(async () => {
  for (const line of formatComparison(rows, withTools.length, SIZES)) {
    console.info(line)
  }
  await handle.close()
})

describe.each(SIZES)('tool count at %i tools', size => {
  test.each(withTools.map(item => [item.id, item] as const))(
    '%s',
    async (_id, testCase) => {
      const base = { id: testCase.id, size, called: [], hit: false, tokens: 0 }
      if (budget.exhausted()) {
        rows.push({ ...base, cost: 0, notRun: stopReason(budget) })
        return
      }
      const run = await createChatRunner(model)
      const costBefore = model.cost()
      const unknownBefore = model.unknownCostCalls()
      const transcript = await runOne({
        db: handle.db,
        testCase,
        run,
        registry: createRegistry(
          withDecoys([...registry.offeredIn('chat')], size),
        ),
      })
      const cost = model.cost() - costBefore
      const costUnknown = model.unknownCostCalls() > unknownBefore
      budget.add(cost)
      if (costUnknown) budget.markUnknown()
      rows.push({
        ...base,
        cost,
        ...(costUnknown && { costUnknown }),
        ...(transcript.error !== undefined
          ? { error: transcript.error }
          : {
              called: transcript.toolCalls.map(call => call.name),
              hit: expectedTools(transcript, testCase.expectTools ?? []).ok,
              tokens: transcript.calls.reduce(
                (sum, call) => sum + call.inputTokens,
                0,
              ),
            }),
      })
    },
  )
})

test('both sizes measured the same cases, with a known cost', () => {
  expect(
    comparisonProblems(
      rows,
      withTools.map(item => item.id),
      SIZES,
    ),
  ).toEqual([])
})
