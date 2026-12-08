import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Logger } from '@poe2/core'
import type { ToolRuntime } from '../../../apps/server/src/run-tool.ts'
import { versions, writeEvidence } from './evidence.ts'
import {
  createSpikeFetch,
  settled,
  type CapturedCall,
  type SpikeFetchOptions,
} from './fetch.ts'
import {
  chatModel,
  DEFAULT_REASONING,
  MODEL_ID,
  SPIKE_USER,
  stepReport,
  type ModelOptions,
} from './model.ts'

export const OPENROUTER = 'https://openrouter.ai/api/v1'

export type Setup = {
  apiKey: string
  logger: Logger
  runtime: ToolRuntime & { close(): Promise<void> }
}

type ModelOverrides = Partial<
  Pick<ModelOptions, 'reasoning' | 'provider' | 'debug'>
> & { fetch?: Omit<SpikeFetchOptions, 'calls'> }

/** Shared state for one experiment: its calls, steps and evidence. */
export function harness(experiment: string, setup: Setup) {
  const calls: CapturedCall[] = []
  const steps: ReturnType<typeof stepReport>[] = []
  const sessionId = randomUUID()
  const settings: Record<string, unknown> = {
    sessionId,
    user: SPIKE_USER,
    reasoning: DEFAULT_REASONING,
  }
  return {
    calls,
    steps,
    sessionId,
    settings,
    model: ({ fetch, ...overrides }: ModelOverrides = {}) => {
      return chatModel({
        apiKey: setup.apiKey,
        fetch: createSpikeFetch({ calls, ...fetch }),
        sessionId,
        ...overrides,
      })
    },
    onStepEnd: (step: Parameters<typeof stepReport>[0]) => {
      const report = stepReport(step)
      steps.push(report)
      console.log(
        JSON.stringify({
          step: report.step,
          generationId: report.generationId,
          finishReason: report.finishReason,
          cost: report.cost,
          toolCalls: report.toolCalls.map(call => call.toolName),
        }),
      )
    },
    save: async (findings: Record<string, unknown>) => {
      const file = await writeEvidence({
        experiment,
        runAt: new Date().toISOString(),
        model: MODEL_ID,
        versions: versions(),
        settings,
        steps,
        calls: await settled(calls),
        findings,
      })
      console.log('evidence:', file)
      console.log(JSON.stringify(findings, null, 2))
    },
  }
}

export type Harness = ReturnType<typeof harness>

/** OpenRouter's stored record of a generation, retried while it is not there yet. */
export async function lookupGeneration(
  apiKey: string,
  id: string,
): Promise<{ lookup?: Record<string, unknown>; waitedMs: number }> {
  const get = createSpikeFetch({ calls: [] })
  let waitedMs = 0
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const response = await get(
      `${OPENROUTER}/generation?id=${encodeURIComponent(id)}`,
      { headers: { authorization: `Bearer ${apiKey}` } },
    )
    if (response.ok) {
      const body = (await response.json()) as { data?: Record<string, unknown> }
      if (body.data !== undefined) return { lookup: body.data, waitedMs }
    } else {
      await response.body?.cancel()
    }
    await sleep(3000)
    waitedMs += 3000
  }
  return { waitedMs }
}
