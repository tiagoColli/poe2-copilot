import type { Logger } from '@poe2/core'
import type { LanguageModelMiddleware } from 'ai'
import { isAbortLike } from './errors.ts'
import type {
  CallEnd,
  ModelCallPatch,
  ModelCallRecorder,
  ModelCallRow,
} from './record-types.ts'

type WrapGenerate = NonNullable<LanguageModelMiddleware['wrapGenerate']>
type WrapStream = NonNullable<LanguageModelMiddleware['wrapStream']>
type GenerateResult = Awaited<ReturnType<WrapGenerate>>
type StreamResult = Awaited<ReturnType<WrapStream>>
type Part = StreamResult['stream'] extends ReadableStream<infer P> ? P : never
type FinishPart = Extract<Part, { type: 'finish' }>

const ENDS = new Set<string>([
  'stop',
  'length',
  'content-filter',
  'tool-calls',
  'error',
  'other',
])

function endOf(unified: string): CallEnd {
  return ENDS.has(unified) ? (unified as CallEnd) : 'other'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function dropUndefined(patch: {
  [K in keyof ModelCallPatch]: ModelCallPatch[K] | undefined
}): ModelCallPatch {
  return Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  )
}

/** What a finished attempt reports: tokens, cost and provider from OpenRouter's metadata. */
function usagePatch(
  result: Pick<FinishPart, 'finishReason' | 'usage' | 'providerMetadata'>,
  generationId?: string,
): ModelCallPatch {
  const openrouter: unknown = result.providerMetadata?.['openrouter']
  const usage = isRecord(openrouter) ? openrouter['usage'] : undefined
  const provider = isRecord(openrouter) ? openrouter['provider'] : undefined
  return dropUndefined({
    generationId,
    provider: typeof provider === 'string' ? provider : undefined,
    inputTokens: number(result.usage.inputTokens.total),
    outputTokens: number(result.usage.outputTokens.total),
    cachedTokens: number(result.usage.inputTokens.cacheRead),
    cost: isRecord(usage) ? number(usage['cost']) : undefined,
    ended: endOf(result.finishReason.unified),
  })
}

/** One provider attempt's row. Writes never fail the call: a failure is logged. */
function openAttempt(
  record: ModelCallRecorder,
  row: ModelCallRow,
  logger: Logger,
) {
  const id = record.open(row).then(
    value => value as string | undefined,
    (err: unknown) => {
      logger.error({ err }, 'model call row was not written')
      return undefined
    },
  )
  let queue: Promise<void> = id.then(() => undefined)
  let closed = false
  const write = (patch: ModelCallPatch) => {
    queue = queue.then(async () => {
      const rowId = await id
      if (rowId === undefined) return
      try {
        await record.update(rowId, patch)
      } catch (err) {
        logger.error({ err }, 'model call row was not updated')
      }
    })
    return queue
  }
  return {
    isClosed: () => closed,
    update: write,
    /** Closes the row once; a later close does nothing. */
    close(patch: ModelCallPatch) {
      if (closed) return queue
      closed = true
      return write(patch)
    },
  }
}

export type RecorderTapOptions = {
  record: ModelCallRecorder
  row: ModelCallRow
  logger: Logger
}

/**
 * Writes one row per provider attempt, so a retried attempt leaves its own
 * row. It opens the row before the provider is called, stores the generation
 * id when the stream names it, and closes the row with usage and cost, or as
 * `aborted` or `error`.
 */
export function recorderTap({
  record,
  row,
  logger,
}: RecorderTapOptions): LanguageModelMiddleware {
  return {
    specificationVersion: 'v4',
    wrapGenerate: async ({ doGenerate }) => {
      const attempt = openAttempt(record, row, logger)
      let result: GenerateResult
      try {
        result = await doGenerate()
      } catch (error) {
        await attempt.close({ ended: isAbortLike(error) ? 'aborted' : 'error' })
        throw error
      }
      await attempt.close(usagePatch(result, result.response?.id))
      return result
    },
    wrapStream: async ({ doStream }) => {
      const attempt = openAttempt(record, row, logger)
      let result: StreamResult
      try {
        result = await doStream()
      } catch (error) {
        await attempt.close({ ended: isAbortLike(error) ? 'aborted' : 'error' })
        throw error
      }
      const reader = result.stream.getReader()
      let named = false
      let failed = false
      const stream = new ReadableStream<Part>({
        async pull(controller) {
          try {
            const { done, value } = await reader.read()
            if (done) {
              await attempt.close({ ended: failed ? 'error' : 'other' })
              controller.close()
              return
            }
            if (value.type === 'response-metadata' && !named) {
              const id = value.id
              if (id !== undefined) {
                named = true
                void attempt.update({ generationId: id })
              }
            }
            if (value.type === 'error') failed = true
            if (value.type === 'finish') await attempt.close(usagePatch(value))
            controller.enqueue(value)
          } catch (error) {
            await attempt.close({
              ended: isAbortLike(error) ? 'aborted' : 'error',
            })
            controller.error(error)
          }
        },
        async cancel(reason) {
          await attempt.close({ ended: 'aborted' })
          await reader.cancel(reason)
        },
      })
      return { ...result, stream }
    },
  }
}
