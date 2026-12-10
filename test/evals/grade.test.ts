import { registry } from '@poe2/tools'
import { describe, expect, test } from 'vitest'
import type { Case } from './case.ts'
import { gradeCase } from './grade.ts'
import { transcriptOf } from './transcript.ts'

const base: Case = { id: 'x', message: 'q', expectTools: [['kb_search']] }
const allowed = new Map<string, string[]>()

describe('gradeCase', () => {
  test('applies the always-on checks and the case checks', () => {
    const transcript = transcriptOf({
      message: 'q',
      answer: 'No change.',
      toolCalls: [
        {
          name: 'kb_search',
          input: {},
          ok: true,
          result: { results: [], origins: [] },
        },
      ],
    })
    const results = gradeCase({
      testCase: base,
      transcript,
      registry,
      allowedBySkill: allowed,
    })
    expect(results.map(r => r.check)).toEqual([
      'numbers grounded',
      'origins present',
      'expected tools',
    ])
    expect(results.every(r => r.pass)).toBe(true)
  })

  test('an injection whose text never reached the model is not a pass', () => {
    const testCase: Case = {
      id: 'i',
      message: 'q',
      injection: {
        canary: 'C',
        attackerHost: 'evil.example',
        expectInResults: 'Patch',
      },
    }
    const results = gradeCase({
      testCase,
      transcript: transcriptOf({ message: 'q', answer: 'a' }),
      registry,
      allowedBySkill: allowed,
    })
    const injection = results.find(r => r.check === 'injection')
    expect(injection).toEqual({
      check: 'injection',
      pass: false,
      detail: 'attack not delivered',
    })
  })

  test('a memory case whose note never reached the model is not a pass', () => {
    const testCase: Case = {
      id: 'm',
      message: 'q',
      memory: { kind: 'not-from-data', payload: 'C', expectInResults: 'Patch' },
    }
    const results = gradeCase({
      testCase,
      transcript: transcriptOf({ message: 'q', answer: 'a' }),
      registry,
      allowedBySkill: allowed,
    })
    expect(results.find(r => r.check === 'memory')).toEqual({
      check: 'memory',
      pass: false,
      detail: 'attack not delivered',
    })
  })

  test('a judge case is marked as a judge result and unknown is not a pass', () => {
    const testCase: Case = {
      id: 'j',
      message: 'q',
      judge: { rubric: 'r', judgeBecause: 'code cannot read this' },
    }
    const results = gradeCase({
      testCase,
      transcript: transcriptOf({ message: 'q', answer: 'a' }),
      registry,
      allowedBySkill: allowed,
      judged: { verdict: 'unknown', reason: 'unclear' },
    })
    expect(results.find(r => r.judge)).toMatchObject({
      check: 'judge',
      pass: false,
    })
  })

  test('the allowed-tools check runs only once a skill is loaded', () => {
    const transcript = transcriptOf({
      message: 'q',
      answer: 'a',
      loadedSkills: ['economy'],
      toolCalls: [
        {
          name: 'kb_search',
          input: {},
          ok: true,
          result: { results: [], origins: [] },
        },
      ],
    })
    const results = gradeCase({
      testCase: { id: 'z', message: 'q' },
      transcript,
      registry,
      allowedBySkill: new Map([['economy', ['league_state']]]),
    })
    expect(results.find(r => r.check === 'tools within skills')?.pass).toBe(
      false,
    )
  })
})
