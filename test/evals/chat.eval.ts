import { registry } from '@poe2/tools'
import { afterAll, describe, expect, test } from 'vitest'
import { createBudget, stopReason } from './budget.ts'
import { allCases } from './cases/index.ts'
import { gradeCase } from './grade.ts'
import { judge } from './judge.ts'
import { createChatRunner, createEvalModel, skillAllowedTools } from './loop.ts'
import { printSummary, redReasons, summarise, type CaseRun } from './report.ts'
import { runOne } from './run-one.ts'
import { openTestDb } from './runtime.ts'
import { evalSettings } from './settings.ts'

// On demand only: `pnpm evals`. One trial per case, so a rate is an anecdote.
const settings = evalSettings(process.env)
const chat = createEvalModel(process.env)
const judgeModel = createEvalModel(process.env)
const handle = openTestDb(process.env)
const budget = createBudget(settings.EVAL_MAX_COST_USD)
const runs: CaseRun[] = []

afterAll(async () => {
  printSummary(summarise(runs))
  await handle.close()
})

describe('chat evals', () => {
  test.each(allCases.map(item => [item.id, item] as const))(
    '%s',
    async (_id, testCase) => {
      if (budget.exhausted()) {
        runs.push({
          id: testCase.id,
          results: [],
          chatCost: 0,
          judgeCost: 0,
          notRun: stopReason(budget),
        })
        return
      }
      const run = await createChatRunner(chat)
      const chatBefore = chat.cost()
      const chatUnknownBefore = chat.unknownCostCalls()
      const transcript = await runOne({ db: handle.db, testCase, run })
      // Read from the recorder, so a turn that threw after real calls still counts.
      const chatCost = chat.cost() - chatBefore
      const chatUnknown = chat.unknownCostCalls() > chatUnknownBefore
      if (transcript.error !== undefined) {
        budget.add(chatCost)
        if (chatUnknown) budget.markUnknown()
        runs.push({
          id: testCase.id,
          results: [],
          chatCost,
          judgeCost: 0,
          error: transcript.error,
          ...(chatUnknown && { costUnknown: true }),
        })
        return
      }
      const before = judgeModel.cost()
      const judgeUnknownBefore = judgeModel.unknownCostCalls()
      const judged =
        testCase.judge === undefined
          ? undefined
          : await judge(judgeModel.bound, {
              rubric: testCase.judge.rubric,
              transcript,
              ...(settings.EVAL_JUDGE_MODEL !== undefined && {
                model: settings.EVAL_JUDGE_MODEL,
              }),
            })
      const judgeCost = judgeModel.cost() - before
      const costUnknown =
        chatUnknown || judgeModel.unknownCostCalls() > judgeUnknownBefore
      budget.add(chatCost + judgeCost)
      if (costUnknown) budget.markUnknown()
      runs.push({
        id: testCase.id,
        results: gradeCase({
          testCase,
          transcript,
          registry,
          allowedBySkill: await skillAllowedTools(),
          ...(judged && { judged }),
        }),
        chatCost,
        judgeCost,
        ...(costUnknown && { costUnknown: true }),
      })
    },
  )

  test('the run stayed within the cost ceiling, with every cost known', () => {
    const skipped = runs.filter(item => item.notRun !== undefined)
    expect(skipped.map(item => `${item.id}: ${item.notRun ?? ''}`)).toEqual([])
    expect(runs.filter(item => item.costUnknown === true)).toEqual([])
  })

  // Without this the run exits 0 with red results. EVAL_ALLOW_RED=1 accepts a
  // red baseline (skills still stubs) and still prints the report.
  test.skipIf(settings.EVAL_ALLOW_RED)(
    'every check passed and every case ran',
    () => {
      expect(redReasons(summarise(runs))).toEqual([])
    },
  )
})
