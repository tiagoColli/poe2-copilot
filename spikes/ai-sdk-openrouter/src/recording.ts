import { join } from 'node:path'
import { isStepCount, streamText } from 'ai'
import { fixturesDir } from './evidence.ts'
import {
  createSpikeFetch,
  type CapturedCall,
  type SpikeFetchOptions,
} from './fetch.ts'
import { chatModel } from './model.ts'
import { standIns } from './stand-ins.ts'

/** Fixed so the recorded request bodies are the same on replay. */
export const FIXTURE_SESSION = 'spike-fixture-session'

export const FIXTURES = {
  text: join(fixturesDir, 'text-answer.json'),
  step1: join(fixturesDir, 'tool-call-step1.json'),
  step2: join(fixturesDir, 'tool-call-step2.json'),
}

const INSTRUCTIONS = 'You are a short, plain assistant for Path of Exile 2.'

type TurnOptions = {
  apiKey: string
  dispatcher: NonNullable<SpikeFetchOptions['dispatcher']>
  calls?: CapturedCall[]
  /** Called after each model call, before the next one starts. */
  onStepEnd?: (stepNumber: number) => Promise<void>
}

function model({ apiKey, dispatcher, calls = [] }: TurnOptions) {
  return chatModel({
    apiKey,
    fetch: createSpikeFetch({ calls, dispatcher }),
    sessionId: FIXTURE_SESSION,
  })
}

/** A turn with no tools: one model call. */
export async function textTurn(options: TurnOptions) {
  const result = streamText({
    model: model(options),
    instructions: INSTRUCTIONS,
    prompt: 'In one sentence, what is a waystone?',
  })
  return { text: await result.text, steps: (await result.steps).length }
}

/** A turn that calls one stand-in tool, then answers: two model calls. */
export async function toolTurn(options: TurnOptions) {
  const result = streamText({
    model: model(options),
    instructions: INSTRUCTIONS,
    prompt: 'Call dummy_lookup_03 with query "x" and tell me the value.',
    tools: standIns(),
    stopWhen: isStepCount(3),
    onStepEnd: async ({ stepNumber }) => {
      await options.onStepEnd?.(stepNumber)
    },
  })
  const steps = await result.steps
  return {
    text: await result.text,
    steps: steps.length,
    toolCalls: steps.flatMap(step => step.toolCalls.map(c => c.toolName)),
  }
}
