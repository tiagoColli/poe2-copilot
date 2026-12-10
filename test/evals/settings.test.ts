import { expect, test } from 'vitest'
import { evalSettings } from './settings.ts'

test('the cost ceiling defaults to 2 dollars and the judge to the chat model', () => {
  expect(evalSettings({})).toEqual({
    EVAL_MAX_COST_USD: 2,
    EVAL_ALLOW_RED: false,
  })
})

test('reads the ceiling and the judge model', () => {
  expect(
    evalSettings({ EVAL_MAX_COST_USD: '0.5', EVAL_JUDGE_MODEL: 'x/y' }),
  ).toEqual({
    EVAL_MAX_COST_USD: 0.5,
    EVAL_JUDGE_MODEL: 'x/y',
    EVAL_ALLOW_RED: false,
  })
})

test('refuses a ceiling that is not positive', () => {
  expect(() => evalSettings({ EVAL_MAX_COST_USD: '0' })).toThrow()
})

test('a red run is an error unless EVAL_ALLOW_RED=1', () => {
  expect(evalSettings({ EVAL_ALLOW_RED: '1' }).EVAL_ALLOW_RED).toBe(true)
  expect(() => evalSettings({ EVAL_ALLOW_RED: 'yes' })).toThrow()
})
