import type { Logger } from '@poe2/core'
import { isAbortLike } from '@poe2/model'
import type { LanguageModelMiddleware } from 'ai'
import { CallLimitReached, CutToolArguments } from './errors.ts'

type WrapStream = NonNullable<LanguageModelMiddleware['wrapStream']>
type Result = Awaited<ReturnType<WrapStream>>
type Part = Result['stream'] extends ReadableStream<infer P> ? P : never
type FinishPart = Extract<Part, { type: 'finish' }>

/** What one model call attempt came to, also a failed, cut or cancelled one. */
export type ModelCallRecord = {
  /** 1 for the first attempt of the turn; retries count. */
  attempt: number
  generationId: string | undefined
  ended: 'finished' | 'cut' | 'error' | 'cancelled'
  /** The SDK's unified finish reason, when the stream finished. */
  finishReason: string | undefined
  inputTokens: number | undefined
  outputTokens: number | undefined
  cachedTokens: number | undefined
  /** Cost in USD as OpenRouter reports it with the usage, when it does. */
  costUsd: number | undefined
  providerMetadata: FinishPart['providerMetadata']
}

export type ModelCallHooks = {
  /** Runs before every attempt. Throw `ModelCallRefused` to refuse the call. */
  beforeModelCall?: (call: { attempt: number }) => void | Promise<void>
  /** Runs after every attempt that reached the model. A failure is logged, never thrown. */
  afterModelCall?: (record: ModelCallRecord) => void | Promise<void>
}

export type ModelGuard = {
  middleware: LanguageModelMiddleware
  /** Attempts made so far, retries included. */
  attempts: () => number
  /** True when a tool call's streamed arguments were cut off and the call was dropped. */
  cutToolArguments: () => boolean
  /** Resolves when every hook promise has settled. */
  settled: () => Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function costOf(metadata: FinishPart['providerMetadata']): number | undefined {
  const openrouter: unknown = metadata?.['openrouter']
  const usage = isRecord(openrouter) ? openrouter['usage'] : undefined
  return isRecord(usage) ? count(usage['cost']) : undefined
}

function parses(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/**
 * A middleware over the model that sees every attempt: it counts them against
 * the turn's limit (retries included), runs the hooks, builds one record per
 * attempt and drops a tool call whose streamed arguments were cut off.
 */
export function guardModel({
  limit,
  hooks = {},
  logger,
}: {
  limit: number
  hooks?: ModelCallHooks
  logger: Logger
}): ModelGuard {
  let attempts = 0
  let cut = false
  const pending: Promise<void>[] = []

  function after(record: ModelCallRecord): void {
    const { afterModelCall } = hooks
    if (afterModelCall === undefined) return
    pending.push(
      (async () => {
        try {
          await afterModelCall(record)
        } catch (err) {
          logger.error({ err }, 'afterModelCall failed')
        }
      })(),
    )
  }

  const middleware: LanguageModelMiddleware = {
    specificationVersion: 'v4',
    wrapStream: async ({ doStream }) => {
      if (attempts >= limit) throw new CallLimitReached(limit)
      attempts += 1
      const attempt = attempts
      await hooks.beforeModelCall?.({ attempt })

      let done = false
      let generationId: string | undefined
      const finishRecord = (
        ended: ModelCallRecord['ended'],
        finish?: FinishPart,
      ): void => {
        if (done) return
        done = true
        after({
          attempt,
          generationId,
          ended,
          finishReason: finish?.finishReason.unified,
          inputTokens: count(finish?.usage.inputTokens.total),
          outputTokens: count(finish?.usage.outputTokens.total),
          cachedTokens: count(finish?.usage.inputTokens.cacheRead),
          costUsd: costOf(finish?.providerMetadata),
          providerMetadata: finish?.providerMetadata,
        })
      }

      let result: Result
      try {
        result = await doStream()
      } catch (error) {
        finishRecord(isAbortLike(error) ? 'cancelled' : 'error')
        throw error
      }

      const reader = result.stream.getReader()
      const toolInputs = new Map<string, string>()
      let sawError = false
      const stream = new ReadableStream<Part>({
        async pull(controller) {
          try {
            const { done: ended, value } = await reader.read()
            if (ended) {
              finishRecord(sawError ? 'error' : 'cut')
              controller.close()
              return
            }
            if (value.type === 'response-metadata') {
              generationId ??= value.id
            } else if (value.type === 'error') {
              sawError = true
            } else if (value.type === 'tool-input-start') {
              toolInputs.set(value.id, '')
            } else if (value.type === 'tool-input-delta') {
              toolInputs.set(
                value.id,
                (toolInputs.get(value.id) ?? '') + value.delta,
              )
            } else if (value.type === 'tool-call') {
              const streamed = toolInputs.get(value.toolCallId)
              if (streamed !== undefined && streamed !== '') {
                if (!parses(streamed)) {
                  cut = true
                  sawError = true
                  controller.enqueue({
                    type: 'error',
                    error: new CutToolArguments(value.toolName),
                  })
                  return
                }
              }
            } else if (value.type === 'finish') {
              finishRecord('finished', value)
            }
            controller.enqueue(value)
            return
          } catch (error) {
            finishRecord(isAbortLike(error) ? 'cancelled' : 'error')
            controller.error(error)
          }
        },
        async cancel(reason) {
          finishRecord('cancelled')
          await reader.cancel(reason)
        },
      })
      return { ...result, stream }
    },
  }

  return {
    middleware,
    attempts: () => attempts,
    cutToolArguments: () => cut,
    settled: async () => {
      await Promise.allSettled(pending)
    },
  }
}
