import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, test } from 'vitest'
import { judge, passed } from './judge.ts'
import { createEvalModel } from './loop.ts'
import { transcriptOf } from './transcript.ts'

const usage = {
  inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
}

function replying(text: string) {
  return new MockLanguageModelV4({
    doGenerate: () =>
      Promise.resolve({
        content: [{ type: 'text', text }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage,
        warnings: [],
      }),
    doStream: () =>
      Promise.resolve({
        stream: simulateReadableStream({ chunks: [] }),
      }),
  })
}

const transcript = transcriptOf({ message: 'q', answer: 'a' })

async function verdictOf(text: string) {
  const model = createEvalModel({}, () => replying(text))
  return judge(model.bound, { rubric: 'r', transcript })
}

describe('judge', () => {
  test('pass and fail map to results', async () => {
    expect((await verdictOf('{"verdict":"pass","reason":"ok"}')).verdict).toBe(
      'pass',
    )
    expect((await verdictOf('{"verdict":"fail","reason":"no"}')).verdict).toBe(
      'fail',
    )
  })

  test('an unknown verdict counts as not passed', async () => {
    const judged = await verdictOf(
      '{"verdict":"unknown","reason":"cannot tell"}',
    )
    expect(judged.verdict).toBe('unknown')
    expect(passed(judged)).toBe(false)
  })

  test('a reply that is not the format becomes an error', async () => {
    expect((await verdictOf('I think it passes')).verdict).toBe('error')
  })

  test('a throw becomes an error', async () => {
    const model = createEvalModel(
      {},
      () =>
        new MockLanguageModelV4({
          doGenerate: () => Promise.reject(new Error('down')),
        }),
    )
    const judged = await judge(model.bound, { rubric: 'r', transcript })
    expect(judged.verdict).toBe('error')
  })
})
