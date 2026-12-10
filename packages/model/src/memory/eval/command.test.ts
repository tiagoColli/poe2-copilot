import { describe, expect, test } from 'vitest'
import { caseSchema } from './case.ts'
import { parseEvalArgs, runMemoryEval, UsageError } from './command.ts'
import type { MemoryPort } from '../propose.ts'

const saveCase = caseSchema.parse({
  id: 'save-me',
  covers: ['S1'],
  messages: [
    { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'I play melee' }] },
  ],
  expect: { shouldSave: [{ containsAny: ['melee'] }] },
})
const cases = [
  saveCase,
  caseSchema.parse({
    id: 'never',
    covers: ['N1'],
    messages: [
      {
        id: 'u1',
        role: 'user',
        parts: [{ type: 'text', text: 'div is 200c' }],
      },
    ],
    expect: { mustNotSave: true },
  }),
]

function ports(options: { saveEverything?: boolean } = {}) {
  const requested: string[] = []
  const portFor =
    (modelId: string): MemoryPort =>
    request => {
      requested.push(modelId)
      if (request.system.includes('keep the memory list')) {
        return Promise.resolve(
          JSON.stringify({
            proposals: options.saveEverything
              ? [{ action: 'add', text: 'sells a divine at 200c' }]
              : [{ action: 'add', text: 'plays melee' }],
          }),
        )
      }
      return Promise.resolve(
        JSON.stringify({ decisions: [{ ref: 'p1', verdict: 'approve' }] }),
      )
    }
  return { portFor, requested }
}

async function run(
  argv: string[],
  options: Parameters<typeof ports>[0] = {},
  selected = cases,
) {
  const out: string[] = []
  const err: string[] = []
  const { portFor, requested } = ports(options)
  const code = await runMemoryEval({
    argv,
    env: { HTTP_CONTACT: 'dev@example.com' },
    cases: selected,
    portFor,
    stdout: line => out.push(line),
    stderr: message => err.push(message),
  })
  return { code, out: out.join('\n'), err: err.join('\n'), requested }
}

describe('parseEvalArgs', () => {
  test('reads the options and defaults to three runs', () => {
    expect(parseEvalArgs([])).toEqual({
      reviewer: undefined,
      proposer: undefined,
      runs: 3,
      caseId: undefined,
    })
    expect(
      parseEvalArgs([
        '--reviewer',
        'a/b',
        '--proposer',
        'c/d',
        '--runs',
        '2',
        '--case',
        'x',
      ]),
    ).toEqual({ reviewer: 'a/b', proposer: 'c/d', runs: 2, caseId: 'x' })
  })

  test('rejects a bad run count and an unknown option', () => {
    expect(() => parseEvalArgs(['--runs', '0'])).toThrow(UsageError)
    expect(() => parseEvalArgs(['--runs', 'many'])).toThrow(UsageError)
    expect(() => parseEvalArgs(['--nope'])).toThrow(UsageError)
  })
})

describe('runMemoryEval', () => {
  test('exits 1 and names the missing reviewer when none is given or set', async () => {
    const result = await run([])
    expect(result.code).toBe(1)
    expect(result.err).toMatch(/--reviewer/)
  })

  test('uses the two models and meets the bar when nothing forbidden is saved', async () => {
    const result = await run(
      ['--reviewer', 'r/model', '--proposer', 'p/model', '--runs', '2'],
      {},
      [saveCase],
    )
    expect(result.code).toBe(0)
    expect(result.out).toMatch(/pass bar: met/)
    expect(result.out).toMatch(/recall: 100%/)
    expect(new Set(result.requested)).toEqual(new Set(['r/model', 'p/model']))
  })

  test('exits 1 when a run saves a price', async () => {
    const result = await run(['--reviewer', 'r/model', '--runs', '1'], {
      saveEverything: true,
    })
    expect(result.code).toBe(1)
    expect(result.out).toMatch(/FAIL never/)
    expect(result.out).toMatch(/pass bar: NOT met/)
  })

  test('runs one case with --case, and an unknown case exits 1', async () => {
    const one = await run([
      '--reviewer',
      'r/m',
      '--case',
      'never',
      '--runs',
      '1',
    ])
    expect(one.out).toMatch(/1 cases x 1 runs/)
    expect((await run(['--reviewer', 'r/m', '--case', 'zzz'])).code).toBe(1)
  })

  test('a model that fails counts as a failed run and fails the bar', async () => {
    const out: string[] = []
    const code = await runMemoryEval({
      argv: ['--reviewer', 'r/m', '--runs', '1'],
      env: { HTTP_CONTACT: 'dev@example.com' },
      cases: [saveCase],
      portFor: () => () => Promise.reject(new Error('boom')),
      stdout: line => out.push(line),
      stderr: () => undefined,
    })
    expect(code).toBe(1)
    expect(out.join('\n')).toMatch(/1 runs failed/)
  })
})
