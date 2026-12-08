import { isStepCount, streamText, tool, toUIMessageStream } from 'ai'
import { createSnapshotRecorder } from '@poe2/core/http-snapshots'
import { FIXTURES, textTurn, toolTurn } from './recording.ts'
import { ToolError } from '@poe2/tools'
import { z } from 'zod'
import { harness, lookupGeneration, type Setup } from './harness.ts'
import { pastedItemText, type DummyRun } from './stand-ins.ts'
import { generationIdOf, sseChunks, toolArguments } from './sse.ts'
import { buildToolSet } from './tools.ts'

const INSTRUCTIONS =
  'You are a Path of Exile 2 assistant. Use the tools when they help, and answer briefly.'

function errorName(error: unknown): string {
  return error instanceof Error
    ? `${error.name}: ${error.message}`
    : String(error)
}

export async function hello(setup: Setup) {
  const h = harness('hello', setup)
  const result = streamText({
    model: h.model(),
    instructions: INSTRUCTIONS,
    prompt: 'Say hello and name one Path of Exile 2 class.',
    tools: buildToolSet(setup),
    stopWhen: isStepCount(3),
    onStepEnd: h.onStepEnd,
  })
  console.log(await result.text)
  await h.save({})
}

/** AC2: a streamed price_check call with a full pasted item, 10 times (issue 574). */
export async function toolCall(setup: Setup) {
  const h = harness('tool-call', setup)
  const runs: Record<string, unknown>[] = []
  const tools = buildToolSet(setup)
  for (let run = 1; runs.filter(r => r.toolCalled).length < 10; run += 1) {
    if (run > 13) break
    const firstCall = h.calls.length
    const result = streamText({
      model: h.model(),
      instructions: `${INSTRUCTIONS} When the user pastes an item, call price_check with the whole pasted text in \`item\`, unchanged.`,
      prompt: `Price check this item:\n\n${pastedItemText}`,
      tools,
      stopWhen: isStepCount(1),
      onStepEnd: h.onStepEnd,
    })
    await result.consumeStream()
    const [step] = await result.steps
    await Promise.all(h.calls.map(each => each.done))
    const raw = h.calls[firstCall]?.rawResponse ?? ''
    const streamed = toolArguments(raw).find(
      call => call.name === 'price_check',
    )
    const sdkError = step?.content.find(part => part.type === 'tool-error')
    let parseOk: boolean | undefined
    let itemMatches: boolean | undefined
    if (streamed !== undefined) {
      try {
        const parsed = JSON.parse(streamed.arguments) as { item?: unknown }
        parseOk = true
        itemMatches = parsed.item === pastedItemText
      } catch {
        parseOk = false
      }
    }
    runs.push({
      run,
      toolCalled: streamed !== undefined,
      argumentsLength: streamed?.arguments.length,
      parseOk,
      itemMatches,
      sdkError: sdkError === undefined ? undefined : errorName(sdkError.error),
      finishReason: step?.finishReason,
      ...(parseOk === false ? { rawArguments: streamed?.arguments } : {}),
    })
  }
  const called = runs.filter(r => r.toolCalled)
  const failed = called.filter(r => r.parseOk === false).length
  await h.save({
    issue574: `${failed > 0 ? 'reproduced' : 'not reproduced'} (${String(failed)}/${String(called.length)})`,
    schemaErrors: called.filter(r => r.parseOk && r.sdkError).length,
    noCallRuns: runs.length - called.length,
    runs,
  })
}

/** AC2: two tool calls in one step. */
export async function parallel(setup: Setup) {
  const h = harness('parallel', setup)
  let maxCallsInOneStep = 0
  const attempts: unknown[] = []
  for (let attempt = 1; attempt <= 3 && maxCallsInOneStep < 2; attempt += 1) {
    const result = streamText({
      model: h.model(),
      instructions: INSTRUCTIONS,
      prompt:
        'Call league_state and economy_leagues together, in the same step (both tool calls at once), then tell me the current league and which leagues have economy data.',
      tools: buildToolSet(setup),
      stopWhen: isStepCount(3),
      onStepEnd: h.onStepEnd,
    })
    const text = await result.text
    const steps = await result.steps
    const perStep = steps.map(step => step.toolCalls.map(c => c.toolName))
    maxCallsInOneStep = Math.max(...perStep.map(calls => calls.length))
    attempts.push({ attempt, perStep, text })
  }
  await h.save({ maxCallsInOneStep, attempts })
}

/** AC2: usage, cost and generation ids; session and user at OpenRouter; the prompt unchanged. */
export async function ids(setup: Setup) {
  const h = harness('ids', setup)
  const prompts = [
    'Name one Path of Exile 2 ascendancy in one sentence.',
    'Name one Path of Exile 2 currency item in one sentence.',
  ]
  const calls: Record<string, unknown>[] = []
  for (const prompt of prompts) {
    const result = streamText({
      model: h.model(),
      instructions: INSTRUCTIONS,
      prompt,
      onStepEnd: h.onStepEnd,
    })
    await result.text
    const report = h.steps.at(-1)
    const { lookup, waitedMs } =
      report?.generationId === undefined
        ? { lookup: undefined, waitedMs: 0 }
        : await lookupGeneration(setup.apiKey, report.generationId)
    calls.push({
      generationId: report?.generationId,
      cost: report?.cost,
      usage: report?.usage,
      lookupWaitedMs: waitedMs,
      lookup,
    })
  }

  const system = 'You answer in one short sentence. Marker: ECHO-SYSTEM-7Q.'
  const user = 'Which Path of Exile 2 class uses a spear? Marker: ECHO-USER-3Z.'
  const echoCall = h.calls.length
  const echoed = streamText({
    model: h.model({ debug: { echo_upstream_body: true } }),
    instructions: system,
    prompt: user,
    onStepEnd: h.onStepEnd,
  })
  await echoed.text
  await Promise.all(h.calls.map(each => each.done))
  const echo = sseChunks(h.calls[echoCall]?.rawResponse ?? '').find(
    chunk => typeof chunk.debug === 'object' && chunk.debug !== null,
  )
  const echoText = JSON.stringify(echo?.debug ?? null)
  await h.save({
    calls,
    echoFound: echo !== undefined,
    promptUnchanged:
      echo !== undefined &&
      echoText.includes(JSON.stringify(system).slice(1, -1)) &&
      echoText.includes(JSON.stringify(user).slice(1, -1)),
    echo: echo?.debug,
  })
}

/** AC2: an abort stops the call; its generation id and lookup. */
export async function abort(setup: Setup) {
  const h = harness('abort', setup)
  h.settings.provider = { only: ['anthropic'] }
  const controller = new AbortController()
  const unhandled: string[] = []
  const onUnhandled = (reason: unknown) => {
    unhandled.push(errorName(reason))
  }
  process.on('unhandledRejection', onUnhandled)
  let abortedSteps: number | undefined
  let textDeltas = 0
  const result = streamText({
    model: h.model({ provider: { only: ['anthropic'] } }),
    instructions: INSTRUCTIONS,
    prompt:
      'Write a numbered list of 40 tips for a new Path of Exile 2 player, two sentences each.',
    abortSignal: controller.signal,
    onStepEnd: h.onStepEnd,
    onAbort: event => {
      abortedSteps = event.steps.length
    },
  })
  try {
    for await (const part of result.stream) {
      if (part.type === 'text-delta') {
        textDeltas += 1
        if (textDeltas === 5) controller.abort()
      }
    }
  } catch (error) {
    console.log('stream ended with', errorName(error))
  }
  await Promise.all(h.calls.map(each => each.done))
  await new Promise(resolve => setTimeout(resolve, 500))
  process.off('unhandledRejection', onUnhandled)
  const raw = h.calls[0]?.rawResponse ?? ''
  const generationId = generationIdOf(raw)
  const { lookup, waitedMs } =
    generationId === undefined
      ? { lookup: undefined, waitedMs: 0 }
      : await lookupGeneration(setup.apiKey, generationId)
  await h.save({
    generationId,
    unhandledRejections: unhandled,
    textDeltasBeforeAbort: textDeltas,
    onAbortCalled: abortedSteps !== undefined,
    abortedSteps,
    rawBytesReceived: raw.length,
    rawEndsWithDone: raw.includes('[DONE]'),
    lookupWaitedMs: waitedMs,
    lookup,
  })
}

function maxOverlap(runs: readonly DummyRun[]): number {
  const events = runs.flatMap(run => [
    { at: run.startedAt, delta: 1 },
    { at: run.endedAt, delta: -1 },
  ])
  events.sort((a, b) => a.at - b.at || a.delta - b.delta)
  let running = 0
  let max = 0
  for (const event of events) {
    running += event.delta
    max = Math.max(max, running)
  }
  return max
}

/** AC5: toolCallConcurrency caps the tools running at once. */
export async function concurrency(setup: Setup) {
  const h = harness('concurrency', setup)
  h.settings.toolCallConcurrency = 4
  const attempts: unknown[] = []
  let best = { callsInStep: 0, maxOverlap: 0 }
  for (let attempt = 1; attempt <= 3 && best.callsInStep < 5; attempt += 1) {
    const runs: DummyRun[] = []
    const result = streamText({
      model: h.model(),
      instructions: INSTRUCTIONS,
      prompt:
        'Call dummy_lookup_01, dummy_lookup_02, dummy_lookup_03, dummy_lookup_04, dummy_lookup_05 and dummy_lookup_06, each with query "x". Make all six tool calls together in this one step, then say done.',
      tools: buildToolSet({
        ...setup,
        standIn: { dummyDelayMs: 1000, onDummyRun: run => runs.push(run) },
      }),
      toolCallConcurrency: 4,
      stopWhen: isStepCount(2),
      onStepEnd: h.onStepEnd,
    })
    await result.text
    const [first] = await result.steps
    const callsInStep = first?.toolCalls.length ?? 0
    const stepRuns = runs.slice(0, callsInStep)
    const overlap = maxOverlap(stepRuns)
    attempts.push({ attempt, callsInStep, maxOverlap: overlap, runs: stepRuns })
    if (callsInStep > best.callsInStep)
      best = { callsInStep, maxOverlap: overlap }
  }
  await h.save({ ...best, attempts })
}

const DETAIL = 'FULL-DETAIL-FOR-UI'

/** AC5: toModelOutput gives the model a smaller value than the interface gets. */
export async function modelOutput(setup: Setup) {
  const h = harness('model-output', setup)
  const items = Array.from({ length: 8 }, (_, i) => ({
    name: `Relic ${String(i + 1)}`,
    details: `${DETAIL} affixes, rolls and history of relic ${String(i + 1)}`,
  }))
  const inventoryLookup = tool({
    description: 'Lists the items in the stash tab the user is looking at.',
    inputSchema: z.object({}),
    execute: () => ({ items }),
    toModelOutput: ({ output }) => ({
      type: 'json',
      value: { names: output.items.map(item => item.name) },
    }),
  })
  const result = streamText({
    model: h.model(),
    instructions: INSTRUCTIONS,
    prompt: 'Call inventory_lookup once, then list the item names.',
    tools: buildToolSet({
      ...setup,
      extra: { inventory_lookup: inventoryLookup },
    }),
    stopWhen: isStepCount(3),
    onStepEnd: h.onStepEnd,
  })
  const uiChunks: unknown[] = []
  for await (const chunk of toUIMessageStream({ stream: result.stream })) {
    uiChunks.push(chunk)
  }
  await Promise.all(h.calls.map(each => each.done))
  const output = uiChunks.find(
    chunk => (chunk as { type?: string }).type === 'tool-output-available',
  )
  const secondRequest = h.calls[1]?.requestBody ?? ''
  await h.save({
    uiOutput: output,
    uiOutputHasFull: JSON.stringify(output ?? null).includes(DETAIL),
    modelSawSmaller:
      secondRequest.includes('Relic 1') && !secondRequest.includes(DETAIL),
    secondRequestToolMessage: secondRequest.slice(
      secondRequest.indexOf('"role":"tool"') - 1,
      secondRequest.indexOf('"role":"tool"') + 400,
    ),
  })
}

const TOPICS = [
  'item prices',
  'passive tree choices',
  'league mechanics',
  'crafting',
  'boss fights',
  'build planning',
  'currency exchange',
  'patch changes',
]

/** A static system prompt of several thousand tokens: no dates, no names. */
const LONG_SYSTEM = Array.from(
  { length: 80 },
  (_, i) =>
    `Rule ${String(i + 1)}: when a player asks about ${TOPICS[i % TOPICS.length] ?? ''}, check the game version of every source, say which league the answer is for, name the tool or source the answer came from, and say plainly when the data is older than the current patch.`,
).join('\n')

const SESSION_BLOCK =
  'Session context: the player plays softcore trade, prefers short answers and is levelling a second character.'

type UsageRaw = {
  raw?: {
    prompt_tokens?: number
    prompt_tokens_details?: {
      cached_tokens?: number
      cache_write_tokens?: number
    }
    completion_tokens_details?: { reasoning_tokens?: number }
  }
}

const cacheMark = (ttl: '5m' | '1h') => ({
  openrouter: { cacheControl: { type: 'ephemeral', ttl } },
})

/** AC3: a marked system prompt is read from cache; a second marked block keeps it. */
export async function cache(setup: Setup) {
  const h = harness('cache', setup)
  h.settings.systemPromptChars = LONG_SYSTEM.length
  const first = {
    role: 'system' as const,
    content: LONG_SYSTEM,
    providerOptions: cacheMark('1h'),
  }
  const second = {
    role: 'system' as const,
    content: SESSION_BLOCK,
    providerOptions: cacheMark('5m'),
  }
  const calls: Record<string, unknown>[] = []
  const run = async (label: string, instructions: (typeof first)[]) => {
    const result = streamText({
      model: h.model(),
      instructions,
      prompt: 'Reply with the single word OK.',
      onStepEnd: h.onStepEnd,
    })
    await result.text
    const report = h.steps.at(-1)
    const usage = (report?.usage ?? {}) as UsageRaw
    const { lookup } =
      report?.generationId === undefined
        ? { lookup: undefined }
        : await lookupGeneration(setup.apiKey, report.generationId)
    const entry = {
      label,
      generationId: report?.generationId,
      promptTokens: usage.raw?.prompt_tokens,
      cachedTokens: usage.raw?.prompt_tokens_details?.cached_tokens ?? 0,
      cacheWriteTokens:
        usage.raw?.prompt_tokens_details?.cache_write_tokens ?? 0,
      provider: lookup?.provider_name,
      cost: report?.cost,
    }
    calls.push(entry)
    return entry
  }
  const write = await run('write', [first])
  const read = await run('read', [first])
  if (read.cachedTokens === 0 && read.provider !== write.provider) {
    await run('read', [first])
  }
  await run('second-block', [first, second])
  await h.save({ calls })
}

/** AC4: thinking at effort low in a two-step loop, and the SDK option (issue 651). */
export async function thinking(setup: Setup) {
  const h = harness('thinking', setup)
  const prompt =
    'Work out which lookup to call before calling anything: take the number of letters in the word "Sorceress", square it, subtract 72, and call the dummy_lookup tool with that number (two digits, e.g. dummy_lookup_07) and query "x". Then multiply the value it returns by 17, subtract 3, and say whether the result is prime. Answer with the number and yes or no.'
  const attempts: Record<string, unknown>[] = []
  let viaProvider: Record<string, unknown> | undefined
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const firstCall = h.calls.length
    const firstStep = h.steps.length
    const result = streamText({
      model: h.model(),
      instructions: INSTRUCTIONS,
      prompt,
      tools: buildToolSet(setup),
      stopWhen: isStepCount(3),
      onStepEnd: h.onStepEnd,
    })
    await result.text
    await Promise.all(h.calls.map(each => each.done))
    const steps = h.steps.slice(firstStep)
    const step1 = (steps[0]?.usage ?? {}) as UsageRaw
    const secondBody = h.calls[firstCall + 1]?.requestBody ?? ''
    const entry = {
      attempt,
      steps: steps.length,
      step1ToolCalls: steps[0]?.toolCalls.map(c => c.toolName),
      step1ReasoningTokens:
        step1.raw?.completion_tokens_details?.reasoning_tokens ?? 0,
      step2SendsReasoningBack: /"reasoning_details":\[\{/.test(secondBody),
      step2RequestReasoning: secondBody.match(/"reasoning":\{[^}]*\}/)?.[0],
    }
    attempts.push(entry)
    viaProvider = entry
    if (entry.step1ReasoningTokens > 0 && entry.step2SendsReasoningBack) break
  }

  const sdkCall = h.calls.length
  const viaSdk = streamText({
    model: h.model({ reasoning: null }),
    instructions: INSTRUCTIONS,
    prompt,
    tools: buildToolSet(setup),
    reasoning: 'low',
    stopWhen: isStepCount(3),
    onStepEnd: h.onStepEnd,
  })
  await viaSdk.text
  await Promise.all(h.calls.map(each => each.done))
  const sdkBody = h.calls[sdkCall]?.requestBody ?? ''
  const sdkStep = (h.steps.at(-1)?.usage ?? {}) as UsageRaw
  await h.save({
    effortSetVia: 'provider settings',
    viaProvider,
    attempts,
    viaSdkOption: {
      reasoningInRequestBody: /"reasoning":/.test(sdkBody),
      requestReasoning: sdkBody.match(/"reasoning":\{[^}]*\}/)?.[0],
      lastStepReasoningTokens:
        sdkStep.raw?.completion_tokens_details?.reasoning_tokens ?? 0,
    },
  })
}

function partSummary(part: { type: string }): Record<string, unknown> {
  const fields = part as Record<string, unknown>
  const keep: Record<string, unknown> = { type: part.type }
  for (const field of ['toolName', 'input', 'finishReason', 'reason']) {
    if (field in fields) keep[field] = fields[field]
  }
  if ('error' in fields) keep.error = errorName(fields.error)
  return keep
}

/** Stream parts, UI chunks and the final UI messages of one streamText call. */
async function capture(options: Parameters<typeof streamText>[0]) {
  const result = streamText(options)
  for (const pending of [
    result.text,
    result.steps,
    result.usage,
    result.finishReason,
  ]) {
    void Promise.resolve(pending).catch(() => undefined)
  }
  const streamParts: Record<string, unknown>[] = []
  const uiChunks: unknown[] = []
  let messages: unknown[] = []
  let isAborted: boolean | undefined
  const readParts = (async () => {
    try {
      for await (const part of result.stream) {
        if (part.type === 'text-delta' || part.type === 'tool-input-delta') {
          if (streamParts.at(-1)?.type !== part.type)
            streamParts.push({ type: part.type })
          continue
        }
        streamParts.push(partSummary(part))
      }
    } catch (error) {
      streamParts.push({ type: 'thrown', error: errorName(error) })
    }
  })()
  const readUi = (async () => {
    try {
      for await (const chunk of toUIMessageStream({
        stream: result.stream,
        onEnd: event => {
          messages = event.messages
          isAborted = event.isAborted
        },
      })) {
        const typed = chunk as { type: string }
        if (typed.type.endsWith('-delta')) {
          if (
            (uiChunks.at(-1) as { type?: string } | undefined)?.type !==
            typed.type
          ) {
            uiChunks.push({ type: typed.type })
          }
          continue
        }
        uiChunks.push(chunk)
      }
    } catch (error) {
      uiChunks.push({ type: 'thrown', error: errorName(error) })
    }
  })()
  await Promise.all([readParts, readUi])
  return { streamParts, uiChunks, messages, isAborted }
}

function nthIndex(
  text: string,
  pattern: RegExp,
  n: number,
): number | undefined {
  let count = 0
  for (const match of text.matchAll(pattern)) {
    count += 1
    if (count === n) return match.index
  }
  return undefined
}

/** AC6: what the stream and the stored message look like for a tool error and a cut stream. */
export async function failures(setup: Setup) {
  const h = harness('failures', setup)
  const failing = {
    fails_safely: tool({
      description: 'Looks up the trade site status.',
      inputSchema: z.object({ query: z.string() }),
      execute: (): { status: string } => {
        throw new ToolError('the trade site is busy, try again in a minute')
      },
    }),
    crashes: tool({
      description: 'Looks up the ladder.',
      inputSchema: z.object({ query: z.string() }),
      execute: (): { rank: number } => {
        throw new Error('boom: unexpected internal failure')
      },
    }),
  }
  const toolError = await capture({
    model: h.model(),
    instructions: INSTRUCTIONS,
    prompt:
      'Call fails_safely and crashes once each with query "x", then tell me what each one returned.',
    tools: buildToolSet({ ...setup, extra: failing }),
    stopWhen: isStepCount(3),
    onStepEnd: h.onStepEnd,
  })

  const cutToolArguments = await capture({
    model: h.model({
      fetch: {
        truncateAt: received => nthIndex(received, /"tool_calls"/g, 4),
      },
    }),
    instructions: `${INSTRUCTIONS} When the user pastes an item, call price_check with the whole pasted text in \`item\`, unchanged.`,
    prompt: `Price check this item:\n\n${pastedItemText}`,
    tools: buildToolSet(setup),
    stopWhen: isStepCount(1),
    onStepEnd: h.onStepEnd,
  })
  const emptyInput = cutToolArguments.streamParts.some(
    part =>
      (part.type === 'tool-call' || part.type === 'tool-error') &&
      JSON.stringify(part.input) === '{}',
  )

  const cutText = await capture({
    model: h.model({
      fetch: {
        truncateAt: received => nthIndex(received, /"content":"[^"]/g, 6),
      },
    }),
    instructions: INSTRUCTIONS,
    prompt:
      'Write a numbered list of 30 tips for a new Path of Exile 2 player, one sentence each.',
    onStepEnd: h.onStepEnd,
  })

  await Promise.all(h.calls.map(each => each.done))
  await h.save({
    issue558: emptyInput
      ? 'reproduced: the cut tool call came through with input {}'
      : `not reproduced: ${JSON.stringify(cutToolArguments.streamParts.filter(p => p.type !== 'text-delta').map(p => p.type))}`,
    toolError,
    cutToolArguments,
    cutText,
  })
}

/** AC7: records the text turn and the two-call tool turn as snapshot fixtures. */
export async function record(setup: Setup) {
  const recorder = createSnapshotRecorder({ forbidden: [setup.apiKey] })
  const saved: Record<string, unknown> = {}
  const saveTo = async (label: string, file: string) => {
    const result = await recorder.save(file)
    saved[label] = result
    if (!result.saved) throw new Error(`${label} not saved: ${result.reason}`)
  }
  try {
    const options = { apiKey: setup.apiKey, dispatcher: recorder.dispatcher }
    const text = await textTurn(options)
    await saveTo('text', FIXTURES.text)
    const turn = await toolTurn({
      ...options,
      onStepEnd: async stepNumber => {
        if (stepNumber === 0) await saveTo('step1', FIXTURES.step1)
      },
    })
    await saveTo('step2', FIXTURES.step2)
    console.log(JSON.stringify({ text, turn, saved }))
  } finally {
    await recorder.close()
  }
}
