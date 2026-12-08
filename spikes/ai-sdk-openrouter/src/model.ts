import {
  createOpenRouter,
  type OpenRouterChatSettings,
} from '@openrouter/ai-sdk-provider'

export const MODEL_ID = 'anthropic/claude-haiku-5.5'
export const SPIKE_USER = 'spike-user'
export const DEFAULT_REASONING = { effort: 'low' } as const

export type ModelOptions = {
  apiKey: string
  fetch: typeof fetch
  sessionId: string
  /** Defaults to effort `low`; `null` sends no reasoning setting. */
  reasoning?: OpenRouterChatSettings['reasoning'] | null
  provider?: OpenRouterChatSettings['provider']
  debug?: OpenRouterChatSettings['debug']
}

/** Haiku 5.5 on OpenRouter, with the spike's user, session and routing. */
export function chatModel({
  apiKey,
  fetch,
  sessionId,
  reasoning,
  provider,
  debug,
}: ModelOptions) {
  const openrouter = createOpenRouter({
    apiKey,
    fetch,
    compatibility: 'strict',
    extraBody: { session_id: sessionId },
  })
  return openrouter.chat(MODEL_ID, {
    user: SPIKE_USER,
    usage: { include: true },
    ...(reasoning === null
      ? {}
      : { reasoning: reasoning ?? DEFAULT_REASONING }),
    ...(provider === undefined ? {} : { provider }),
    ...(debug === undefined ? {} : { debug }),
  })
}

/** What the run reports per model call, read from a finished step. */
export function stepReport(step: {
  stepNumber: number
  finishReason: unknown
  usage: unknown
  response: { id?: string }
  providerMetadata?: Record<string, unknown> | undefined
  toolCalls: readonly { toolName: string; input: unknown }[]
}) {
  const openrouter = step.providerMetadata?.openrouter as
    { usage?: { cost?: number } } | undefined
  return {
    step: step.stepNumber,
    generationId: step.response.id,
    finishReason: step.finishReason,
    usage: step.usage,
    cost: openrouter?.usage?.cost,
    toolCalls: step.toolCalls.map(({ toolName, input }) => ({
      toolName,
      input,
    })),
  }
}
