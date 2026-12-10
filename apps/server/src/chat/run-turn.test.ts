import { createLogger, loadConfig } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { memorySaveOutput } from '@poe2/shapes'
import { createRegistry, defineTool, ToolError } from '@poe2/tools'
import { testToolContext } from '@poe2/tools/testing'
import {
  readUIMessageStream,
  type ModelMessage,
  type UIMessage,
  type UIMessageChunk,
} from 'ai'
import { describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import type { ToolRuntime } from '../run-tool.ts'
import { chatLimits, type ChatLimits } from './limits.ts'
import type { ModelCallHooks } from './model-guard.ts'
import { runTurn, type TurnResult } from './run-turn.ts'
import {
  cutStream,
  cutToolArguments,
  errorBeforeStart,
  midStreamError,
  scriptedModel,
  silent,
  slowText,
  testStream,
  textStep,
  toolStep,
  type Step,
} from './test-model.ts'

const noRuntime: ToolRuntime = {
  sources: testToolContext().sources,
  db: undefined,
  jobs: undefined,
}

const defaults = chatLimits(loadConfig({ HTTP_CONTACT: 'dev@example.com' }))

const gauge = { active: 0, max: 0 }
let hangMs = 400
let hangStarted = false

const lookup = defineTool({
  name: 'lookup',
  description: 'Looks a value up.',
  input: z.object({ q: z.string() }),
  output: z.unknown(),
  handler: ({ q }) => ({ value: q }),
})
const broken = defineTool({
  name: 'broken',
  description: 'Always fails with a source error.',
  input: z.object({ q: z.string().optional() }),
  output: z.unknown(),
  handler: () => {
    throw new ToolError('poe2scout answered HTTP 503')
  },
})
const strict = defineTool({
  name: 'strict',
  description: 'Needs a number.',
  input: z.object({ n: z.number() }),
  output: z.unknown(),
  handler: ({ n }) => ({ n }),
})
const busy = defineTool({
  name: 'busy',
  description: 'Tracks how many run at once.',
  input: z.object({ i: z.number() }),
  output: z.unknown(),
  handler: async ({ i }) => {
    gauge.active += 1
    gauge.max = Math.max(gauge.max, gauge.active)
    await new Promise(resolve => setTimeout(resolve, 15))
    gauge.active -= 1
    return { i }
  },
})
const hang = defineTool({
  name: 'hang',
  description: 'Ignores its signal.',
  input: z.object({}),
  output: z.unknown(),
  handler: async () => {
    hangStarted = true
    await new Promise(resolve => setTimeout(resolve, hangMs))
    return { late: true }
  },
})
const registry = createRegistry([lookup, broken, strict, busy, hang])

const user = { id: 'u1', role: 'member' as const }
const question: ModelMessage[] = [{ role: 'user', content: 'hi' }]
const original: UIMessage[] = [
  { id: 'u-1', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
]

function setup(
  steps: Step[],
  {
    limits = {},
    history = question,
    hooks,
    signal,
    ui,
  }: {
    limits?: Partial<ChatLimits>
    history?: ModelMessage[]
    hooks?: ModelCallHooks
    signal?: AbortSignal
    ui?: Parameters<typeof runTurn>[0]['ui']
  } = {},
) {
  const out = capture()
  const logger = createLogger(
    { level: 'debug', nodeEnv: 'test', secrets: {} },
    out.stream,
  )
  const model = scriptedModel(steps)
  const turn = runTurn({
    stream: testStream(model),
    instructions: 'You are a test assistant.',
    history,
    originalMessages: original,
    toolbox: { registry, runtime: noRuntime, user },
    limits: { ...defaults, ...limits },
    logger,
    ...(hooks && { hooks }),
    ...(signal && { signal }),
    ...(ui && { ui }),
  })
  return { model, out, ...turn }
}

async function collect(
  events: ReadableStream<UIMessageChunk>,
): Promise<UIMessageChunk[]> {
  const chunks: UIMessageChunk[] = []
  for await (const chunk of events as unknown as AsyncIterable<UIMessageChunk>) {
    chunks.push(chunk)
  }
  return chunks
}

async function finish(turn: {
  events: ReadableStream<UIMessageChunk>
  done: Promise<TurnResult>
}) {
  const [chunks, result] = await Promise.all([collect(turn.events), turn.done])
  return { chunks, result }
}

type Prompt = ReturnType<
  typeof scriptedModel
>['doStreamCalls'][number]['prompt']

const roles = (prompt: Prompt) => prompt.map(message => message.role)

function textOf(parts: TurnResult['parts']): string {
  return parts.map(part => (part.type === 'text' ? part.text : '')).join('')
}

function toolRounds(count: number): Step[] {
  return Array.from({ length: count }, (_, index) =>
    toolStep([{ name: 'lookup', input: { q: `q${String(index)}` } }]),
  )
}

describe('runTurn: a plain answer and its events', () => {
  test('a plain answer streams text chunks and ends complete', async () => {
    const { chunks, result } = await finish(setup([textStep('Hello there')]))
    expect(chunks.filter(chunk => chunk.type === 'text-delta')).toHaveLength(1)
    expect(result.status).toBe('complete')
    expect(textOf(result.parts)).toBe('Hello there')
    expect(result.finishReason).toBe('stop')
    expect(result.wrapUp).toBeUndefined()
    expect(result.toolFailures).toEqual([])
    expect(result.modelCalls).toHaveLength(1)
  })

  test('events and the final parts agree', async () => {
    const turn = setup([
      toolStep([{ name: 'lookup', input: { q: 'a' } }]),
      textStep('The value is a'),
    ])
    const [events, branch] = turn.events.tee()
    const snapshots: UIMessage[] = []
    for await (const message of readUIMessageStream({ stream: branch })) {
      snapshots.push(message)
    }
    void events.cancel()
    const result = await turn.done
    expect(snapshots.at(-1)?.parts).toEqual(result.parts)
    expect(result.parts.map(part => part.type)).toContain('tool-lookup')
  })

  test('done resolves when nobody reads the events', async () => {
    const turn = setup([textStep('Hello')])
    const result = await turn.done
    expect(result.status).toBe('complete')
    expect(textOf(result.parts)).toBe('Hello')
  })

  test('the history sent to the model has no reasoning from earlier messages', async () => {
    const history: ModelMessage[] = [
      { role: 'user', content: 'q1' },
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'private thoughts' },
          { type: 'text', text: 'a1' },
        ],
      },
      { role: 'user', content: 'q2' },
    ]
    const turn = setup([textStep('ok')], { history })
    await finish(turn)
    const prompt = turn.model.doStreamCalls[0]?.prompt ?? []
    expect(JSON.stringify(prompt)).not.toContain('private thoughts')
    expect(JSON.stringify(prompt)).toContain('a1')
  })

  test("the step callback fires once per step and the stream's start chunk carries the given message id", async () => {
    const onStepEnd = vi.fn()
    const turn = setup(
      [toolStep([{ name: 'lookup', input: { q: 'a' } }]), textStep('done')],
      { ui: { messageId: 'assistant-7', onStepEnd } },
    )
    const { chunks, result } = await finish(turn)
    expect(onStepEnd).toHaveBeenCalledTimes(2)
    const start = chunks.find(chunk => chunk.type === 'start')
    expect(start).toMatchObject({ messageId: 'assistant-7' })
    expect(result.status).toBe('complete')
  })

  test('reasoning parts are not sent to the browser by default', async () => {
    const turn = setup([
      toolStep([{ name: 'lookup', input: { q: 'a' } }], {
        reasoning: 'hidden',
      }),
      textStep('done'),
    ])
    const { chunks } = await finish(turn)
    expect(chunks.map(chunk => chunk.type)).not.toContain('reasoning-delta')
  })
})

describe('runTurn: tool rounds, concurrency and the cap', () => {
  test('several tool calls in one step all run and their results go back together', async () => {
    const turn = setup([
      toolStep([
        { name: 'lookup', input: { q: 'a' } },
        { name: 'lookup', input: { q: 'b' } },
        { name: 'lookup', input: { q: 'c' } },
      ]),
      textStep('done'),
    ])
    const { result } = await finish(turn)
    const second = turn.model.doStreamCalls[1]?.prompt ?? []
    const toolMessage = second.find(message => message.role === 'tool')
    expect(
      Array.isArray(toolMessage?.content) ? toolMessage.content : [],
    ).toHaveLength(3)
    expect(result.status).toBe('complete')
  })

  test('at most 4 tools run at once', async () => {
    gauge.active = 0
    gauge.max = 0
    const turn = setup([
      toolStep(
        Array.from({ length: 7 }, (_, i) => ({ name: 'busy', input: { i } })),
      ),
      textStep('done'),
    ])
    await finish(turn)
    expect(gauge.max).toBe(4)
  })

  test('after 8 tool rounds the 9th call has tools off and is told to say what is missing', async () => {
    const turn = setup([...toolRounds(8), textStep('Here is what I have')])
    const { result } = await finish(turn)
    const calls = turn.model.doStreamCalls
    expect(calls).toHaveLength(9)
    expect(calls[7]?.toolChoice).not.toEqual({ type: 'none' })
    const last = calls[8]
    expect(last?.toolChoice).toEqual({ type: 'none' })
    expect(last?.tools?.length).toBeGreaterThan(0)
    const lastMessage = last?.prompt.at(-1)
    expect(lastMessage?.role).toBe('user')
    expect(JSON.stringify(lastMessage)).toContain('Tools are now turned off')
    expect(result.wrapUp).toBe('tool_rounds')
    expect(result.status).toBe('complete')
  })

  test("the wrap-up call's prompt holds every earlier tool call and tool result of the turn, in order, then the added user message last", async () => {
    const turn = setup([...toolRounds(2), textStep('final')], {
      limits: { toolRounds: 2 },
    })
    await finish(turn)
    const prompt = turn.model.doStreamCalls[2]?.prompt ?? []
    expect(roles(prompt)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
      'assistant',
      'tool',
      'user',
    ])
    const text = JSON.stringify(prompt)
    expect(text.indexOf('"q0"')).toBeLessThan(text.indexOf('"q1"'))
  })

  test('the answer of the wrap-up call is the final part', async () => {
    const turn = setup([...toolRounds(1), textStep('From what I have')], {
      limits: { toolRounds: 1 },
    })
    const { result } = await finish(turn)
    expect(result.parts.at(-1)).toMatchObject({
      type: 'text',
      text: 'From what I have',
    })
  })

  test('a model that calls a tool at the wrap-up ends as an error and the tool does not run', async () => {
    const turn = setup([...toolRounds(1), ...toolRounds(1)], {
      limits: { toolRounds: 1 },
    })
    const { result } = await finish(turn)
    expect(result.status).toBe('error')
    expect(result.reason).toBe('tool_choice')
    expect(
      result.parts.filter(
        part =>
          part.type === 'tool-lookup' && part.state === 'output-available',
      ),
    ).toHaveLength(1)
  })

  test('the limits are the ones given', async () => {
    const turn = setup([...toolRounds(2), textStep('x')], {
      limits: { toolRounds: 2 },
    })
    await finish(turn)
    expect(turn.model.doStreamCalls).toHaveLength(3)
    expect(turn.model.doStreamCalls[2]?.toolChoice).toEqual({ type: 'none' })
  })

  test('reasoning is sent back inside a turn', async () => {
    const turn = setup([
      toolStep([{ name: 'lookup', input: { q: 'a' } }], {
        reasoning: 'step one thinking',
      }),
      textStep('done'),
    ])
    await finish(turn)
    const second = JSON.stringify(turn.model.doStreamCalls[1]?.prompt)
    expect(second).toContain('step one thinking')
  })
})

describe('runTurn: tool failures', () => {
  test('a tool error goes back to the model and the turn goes on', async () => {
    const turn = setup([
      toolStep([{ name: 'broken', input: {} }]),
      textStep('The source is down'),
    ])
    const { result } = await finish(turn)
    expect(result.status).toBe('complete')
    expect(JSON.stringify(turn.model.doStreamCalls[1]?.prompt)).toContain(
      'poe2scout answered HTTP 503',
    )
    expect(
      result.parts.some(
        part => part.type === 'tool-broken' && part.state === 'output-error',
      ),
    ).toBe(true)
    expect(result.toolFailures).toEqual([
      { tool: 'broken', message: 'poe2scout answered HTTP 503' },
    ])
  })

  test('a bad tool input goes back with the problems and the model corrects it', async () => {
    const turn = setup([
      toolStep([{ name: 'strict', input: { n: 'five' } }]),
      toolStep([{ name: 'strict', input: { n: 5 } }]),
      textStep('done'),
    ])
    const { result } = await finish(turn)
    expect(JSON.stringify(turn.model.doStreamCalls[1]?.prompt)).toContain(
      'Invalid input: n: ',
    )
    expect(result.status).toBe('complete')
    expect(result.toolFailures).toHaveLength(1)
  })

  test('three bad inputs in a row count as three failures and trigger the wrap-up', async () => {
    const bad = (n: string) => toolStep([{ name: 'strict', input: { n } }])
    const turn = setup([bad('a'), bad('b'), bad('c'), textStep('sorry')])
    const { result } = await finish(turn)
    expect(result.toolFailures).toHaveLength(3)
    expect(result.wrapUp).toBe('tool_failures')
    expect(turn.model.doStreamCalls[3]?.toolChoice).toEqual({ type: 'none' })
  })

  test('after 3 failures the next call has tools off and the message names the failed tools and their sources', async () => {
    const turn = setup([
      toolStep([
        { name: 'broken', input: { q: '1' } },
        { name: 'broken', input: { q: '2' } },
        { name: 'broken', input: { q: '3' } },
      ]),
      textStep('The source is down'),
    ])
    const { result } = await finish(turn)
    const last = turn.model.doStreamCalls[1]
    expect(last?.toolChoice).toEqual({ type: 'none' })
    const message = JSON.stringify(last?.prompt.at(-1))
    expect(message).toContain('broken')
    expect(message).toContain('poe2scout answered HTTP 503')
    expect(result.wrapUp).toBe('tool_failures')
  })

  test('the same failing call is not run a third time', async () => {
    const turn = setup(
      [
        toolStep([{ name: 'broken', input: { q: 'x' } }]),
        toolStep([{ name: 'broken', input: { q: 'x' } }]),
        toolStep([{ name: 'broken', input: { q: 'x' } }]),
        textStep('done'),
      ],
      { limits: { toolFailures: 10 } },
    )
    const { result } = await finish(turn)
    expect(result.toolFailures).toHaveLength(2)
    expect(JSON.stringify(turn.model.doStreamCalls[3]?.prompt)).toContain(
      'already made twice',
    )
  })
})

describe('runTurn: model errors', () => {
  test.each([
    [401, /key was refused/],
    [402, /out of model credit/],
    [429, /busy/],
    [500, /problem at the provider/],
  ])(
    'a refusal before the first token ends the turn with a safe message (%s)',
    async (status, message) => {
      const retryable = status === 429 || status === 500
      const steps = [0, 1, 2].map(() => errorBeforeStart(status, retryable))
      const turn = setup(steps)
      const { result } = await finish(turn)
      expect(result.status).toBe('error')
      expect(result.reason).toBe('model_unavailable')
      expect(result.message).toMatch(message)
      expect(result.message).not.toContain('SENTINEL')
      expect(result.parts).toEqual([])
      expect(turn.model.doStreamCalls).toHaveLength(retryable ? 3 : 1)
    },
  )

  test('a 429 then success makes 2 calls and the answer completes', async () => {
    const records: number[] = []
    const turn = setup([errorBeforeStart(429, true), textStep('ok')], {
      hooks: { afterModelCall: record => void records.push(record.attempt) },
    })
    const { result } = await finish(turn)
    expect(result.status).toBe('complete')
    expect(turn.model.doStreamCalls).toHaveLength(2)
    expect(records).toEqual([1, 2])
  })

  test('8 tool rounds with 2 retries still end with a wrap-up answer, not call_limit', async () => {
    const steps = [
      errorBeforeStart(500, true),
      errorBeforeStart(500, true),
      ...toolRounds(7),
      textStep('wrapped up'),
    ]
    const turn = setup(steps)
    const { result } = await finish(turn)
    expect(result.status).toBe('complete')
    expect(result.wrapUp).toBe('tool_rounds')
    expect(turn.model.doStreamCalls).toHaveLength(10)
  })

  test('an unknown model error is logged with its bounded fields only', async () => {
    const turn = setup([errorBeforeStart(400)])
    const { result } = await finish(turn)
    expect(result.status).toBe('error')
    expect(result.reason).toBe('model_error')
    const logs = JSON.stringify(turn.out.lines())
    expect(logs).toContain('model call failed')
    expect(logs).not.toContain('SENTINEL')
  })

  test('a model error in mid-stream ends the turn as an error and keeps the text so far', async () => {
    const { result } = await finish(setup([midStreamError('Half an answer')]))
    expect(result.status).toBe('error')
    expect(result.reason).toBe('model_error')
    expect(textOf(result.parts)).toBe('Half an answer')
  })

  test('a cut stream ends interrupted with the text so far', async () => {
    const { result } = await finish(setup([cutStream('Half an')]))
    expect(result.status).toBe('interrupted')
    expect(result.reason).toBe('cut_stream')
    expect(textOf(result.parts)).toBe('Half an')
  })

  test('a stream cut inside tool arguments ends interrupted and the tool does not run', async () => {
    const turn = setup([cutToolArguments('strict'), textStep('never')])
    const { result } = await finish(turn)
    expect(result.status).toBe('interrupted')
    expect(
      result.parts.some(
        part =>
          part.type === 'tool-strict' && part.state === 'output-available',
      ),
    ).toBe(false)
    expect(turn.model.doStreamCalls).toHaveLength(1)
  })

  test('never more than 10 model calls, retries included', async () => {
    const steps: Step[] = []
    for (let round = 0; round < 25; round += 1) {
      if (round % 2 === 0) steps.push(errorBeforeStart(500, true))
      steps.push(
        toolStep([{ name: 'lookup', input: { q: `q${String(round)}` } }]),
      )
    }
    const turn = setup(steps, {
      limits: { toolRounds: 20, modelCalls: 10, toolFailures: 100 },
    })
    const { result } = await finish(turn)
    expect(turn.model.doStreamCalls.length).toBeLessThanOrEqual(10)
    expect(result.modelCalls.length).toBeLessThanOrEqual(10)
    expect(['error', 'complete']).toContain(result.status)
  })

  test('a refusal from beforeModelCall ends the turn with its message and its code and makes no call', async () => {
    const { ModelCallRefused } = await import('./errors.ts')
    const turn = setup([textStep('never')], {
      hooks: {
        beforeModelCall: () => {
          throw new ModelCallRefused('Over the daily cap', 'spend_cap')
        },
      },
    })
    const { result } = await finish(turn)
    expect(result).toMatchObject({
      status: 'error',
      reason: 'refused',
      message: 'Over the daily cap',
      code: 'spend_cap',
    })
    expect(turn.model.doStreamCalls).toHaveLength(0)
  })

  test('afterModelCall gets one record per attempt', async () => {
    const seen: string[] = []
    const turn = setup(
      [toolStep([{ name: 'lookup', input: { q: 'a' } }]), textStep('done')],
      { hooks: { afterModelCall: record => void seen.push(record.ended) } },
    )
    const { result } = await finish(turn)
    expect(seen).toEqual(['finished', 'finished'])
    expect(result.modelCalls.map(call => call.generationId)).toEqual([
      expect.stringMatching(/^gen-/),
      expect.stringMatching(/^gen-/),
    ])
  })
})

describe('runTurn: stop and timeouts', () => {
  test('stopping before the first call makes no model call and returns no parts, marked stopped', async () => {
    const stop = new AbortController()
    stop.abort()
    const turn = setup([textStep('never')], { signal: stop.signal })
    const { result } = await finish(turn)
    expect(result).toMatchObject({ status: 'stopped', parts: [] })
    expect(turn.model.doStreamCalls).toHaveLength(0)
  })

  test('stopping during the answer ends the call, returns the text so far and is marked stopped', async () => {
    const stop = new AbortController()
    const slow = slowText({ chunks: 200, everyMs: 10 })
    const turn = setup([slow], { signal: stop.signal })
    const reading = collect(turn.events)
    await new Promise(resolve => setTimeout(resolve, 80))
    stop.abort()
    await reading
    const result = await turn.done
    expect(result.status).toBe('stopped')
    expect(textOf(result.parts)).toContain('word1')
    expect(slow.cancelled).toBe(true)
    expect(result.modelCalls).toHaveLength(1)
    expect(result.modelCalls[0]).toMatchObject({ ended: 'cancelled' })
    expect(result.modelCalls[0]?.generationId).toMatch(/^gen-/)
  })

  test('stopping during a tool starts no new tool and returns the parts so far, marked stopped', async () => {
    const stop = new AbortController()
    const turn = setup(
      [
        toolStep([{ name: 'hang', input: {} }]),
        toolStep([{ name: 'lookup', input: { q: 'never' } }]),
      ],
      { signal: stop.signal },
    )
    hangStarted = false
    const reading = collect(turn.events)
    await vi.waitFor(() => {
      expect(hangStarted).toBe(true)
    })
    stop.abort()
    await reading
    const result = await turn.done
    expect(result.status).toBe('stopped')
    expect(turn.model.doStreamCalls).toHaveLength(1)
    expect(result.parts.some(part => part.type === 'tool-hang')).toBe(true)
    expect(result.toolFailures).toEqual([])
  })

  test('stop, a tool timeout and the turn timeout due in the same millisecond (stop first) end the turn stopped', async () => {
    const stop = new AbortController()
    setTimeout(() => {
      stop.abort()
    }, 30)
    const turn = setup([toolStep([{ name: 'hang', input: {} }])], {
      signal: stop.signal,
      limits: {
        turnTimeoutMs: 30,
        toolTimeoutMs: { short: 30, long: 30 },
      },
    })
    await collect(turn.events)
    const result = await turn.done
    expect(result.status).toBe('stopped')
  })

  test('a model call that sends nothing is cut after the limit and the turn ends as an error', async () => {
    const turn = setup([silent()], { limits: { modelCallTimeoutMs: 60 } })
    const { result } = await finish(turn)
    expect(result.status).toBe('error')
    expect(result.reason).toBe('timeout')
    expect(result.message).toBeDefined()
  })

  test('a turn longer than the limit ends as an error with a safe message and keeps the parts so far', async () => {
    const turn = setup([slowText({ chunks: 500, everyMs: 10 })], {
      limits: { turnTimeoutMs: 120 },
    })
    const { result } = await finish(turn)
    expect(result.status).toBe('error')
    expect(result.reason).toBe('timeout')
    expect(textOf(result.parts)).toContain('word1')
  })

  test('the stop signal reaches the tool', async () => {
    let seen: AbortSignal | undefined
    const probe = defineTool({
      name: 'probe',
      description: 'Records its signal.',
      input: z.object({}),
      output: z.unknown(),
      handler: async (_input, ctx) => {
        seen = ctx.signal
        await new Promise(resolve => setTimeout(resolve, 200))
        return {}
      },
    })
    const stop = new AbortController()
    const out = capture()
    const model = scriptedModel([toolStep([{ name: 'probe', input: {} }])])
    const turn = runTurn({
      stream: testStream(model),
      instructions: 'x',
      history: question,
      originalMessages: original,
      toolbox: { registry: createRegistry([probe]), runtime: noRuntime, user },
      limits: defaults,
      logger: createLogger(
        { level: 'silent', nodeEnv: 'test', secrets: {} },
        out.stream,
      ),
      signal: stop.signal,
    })
    const reading = collect(turn.events)
    await vi.waitFor(() => {
      expect(seen).toBeDefined()
    })
    expect(seen?.aborted).toBe(false)
    stop.abort()
    await reading
    await turn.done
    expect(seen?.aborted).toBe(true)
  })

  test('a stopped turn raises no unhandled rejection', async () => {
    const seen: unknown[] = []
    const listener = (reason: unknown) => seen.push(reason)
    process.on('unhandledRejection', listener)
    try {
      for (let round = 0; round < 10; round += 1) {
        const stop = new AbortController()
        const steps =
          round % 2 === 0
            ? [slowText({ chunks: 100, everyMs: 5 })]
            : [toolStep([{ name: 'hang', input: {} }])]
        hangMs = 80
        const turn = setup(steps, { signal: stop.signal })
        const reading = collect(turn.events)
        await new Promise(resolve => setTimeout(resolve, 25))
        stop.abort()
        await reading
        await turn.done
      }
      await new Promise(resolve => setTimeout(resolve, 150))
    } finally {
      process.off('unhandledRejection', listener)
      hangMs = 400
    }
    expect(seen).toEqual([])
  })
})

describe('runTurn: memory_save', () => {
  test('a scripted turn shows the memory_save call with its input and result', async () => {
    const seen: (string | undefined)[] = []
    const memorySave = defineTool({
      name: 'memory_save',
      description: 'Saves a note.',
      input: z.object({ text: z.string() }),
      output: memorySaveOutput,
      offeredIn: ['chat'],
      handler: ({ text }, ctx) => {
        seen.push(ctx.conversationId)
        return {
          id: '0195f8a0-0000-7000-8000-000000000001',
          text,
          league: null,
          alreadySaved: false,
        }
      },
    })
    const out = capture()
    const model = scriptedModel([
      toolStep([{ name: 'memory_save', input: { text: 'prefers melee' } }]),
      textStep('Saved.'),
    ])
    const turn = runTurn({
      stream: testStream(model),
      instructions: 'x',
      history: question,
      originalMessages: original,
      toolbox: {
        registry: createRegistry([memorySave]),
        runtime: noRuntime,
        user,
        conversationId: 'c-1',
      },
      limits: defaults,
      logger: createLogger(
        { level: 'silent', nodeEnv: 'test', secrets: {} },
        out.stream,
      ),
    })
    const { chunks, result } = await finish(turn)
    const part = result.parts.find(p => p.type === 'tool-memory_save')
    expect(part).toMatchObject({
      input: { text: 'prefers melee' },
      output: { text: 'prefers melee', alreadySaved: false },
    })
    expect(chunks.map(chunk => chunk.type)).toContain('tool-output-available')
    expect(seen).toEqual(['c-1'])
  })
})
