import { createOpenRouter } from '@openrouter/ai-sdk-provider'
import type { Logger } from '@poe2/core'
import { openrouter, SourceResponseError, type Sources } from '@poe2/sources'
import {
  generateText,
  streamText,
  wrapLanguageModel,
  type LanguageModel,
  type LanguageModelMiddleware,
  type OutputInterface as Output,
  type StreamTextResult,
  type ToolSet,
} from 'ai'
import {
  ModelCallError,
  ModelUnavailableError,
  toModelCallError,
} from './errors.ts'
import { recorderTap } from './record.ts'
import type {
  ModelCallRecorder,
  ModelCallRow,
  Purpose,
  Scope,
} from './record-types.ts'
import { modelSettings, outputLimit, type ModelConfig } from './settings.ts'

/** The SDK's own context type, which `ai` does not export by name. */
type Context =
  ReturnType<typeof streamText> extends StreamTextResult<
    ToolSet,
    infer C,
    Output
  >
    ? C
    : never

type StreamOptions<TOOLS extends ToolSet, OUTPUT extends Output> = Parameters<
  typeof streamText<TOOLS, Context, OUTPUT>
>[0]
type GenerateOptions<TOOLS extends ToolSet, OUTPUT extends Output> = Parameters<
  typeof generateText<TOOLS, Context, OUTPUT>
>[0]

/** What this package decides, so a call cannot set it. */
type Owned =
  | 'model'
  | 'providerOptions'
  | 'maxRetries'
  | 'onLanguageModelCallStart'
  | 'experimental_onLanguageModelCallStart'
  | 'onLanguageModelCallEnd'
  | 'experimental_onLanguageModelCallEnd'

type CallFields = {
  purpose: Purpose
  /** Who and what the call is for. Leave out for a call that belongs to no one. */
  scope?: Scope
  /** A model id from config, replacing the purpose's default. */
  model?: string
  /** Wraps the model outside the recorder, such as a call limit: a refused attempt writes no row. */
  guardModel?: LanguageModelMiddleware
}

/** A call, with the SDK's prompt, tools, loop and abort options. The model, provider options and retries are this package's. */
export type StreamCall<
  TOOLS extends ToolSet = ToolSet,
  OUTPUT extends Output = Output,
> = Omit<StreamOptions<TOOLS, OUTPUT>, Owned> &
  CallFields & { record: ModelCallRecorder }

export type GenerateCall<
  TOOLS extends ToolSet = ToolSet,
  OUTPUT extends Output = Output,
> = Omit<GenerateOptions<TOOLS, OUTPUT>, Owned> &
  CallFields & { record: ModelCallRecorder }

/** A call to a bound client: the recorder and scope are already set. */
export type BoundStreamCall<
  TOOLS extends ToolSet = ToolSet,
  OUTPUT extends Output = Output,
> = Omit<StreamCall<TOOLS, OUTPUT>, 'record'>
export type BoundGenerateCall<
  TOOLS extends ToolSet = ToolSet,
  OUTPUT extends Output = Output,
> = Omit<GenerateCall<TOOLS, OUTPUT>, 'record'>

export type StreamResult<
  TOOLS extends ToolSet = ToolSet,
  OUTPUT extends Output = Output,
> = ReturnType<typeof streamText<TOOLS, Context, OUTPUT>>
export type GenerateResult<
  TOOLS extends ToolSet = ToolSet,
  OUTPUT extends Output = Output,
> = Awaited<ReturnType<typeof generateText<TOOLS, Context, OUTPUT>>>

export type Bound = {
  stream<TOOLS extends ToolSet = ToolSet, OUTPUT extends Output = Output>(
    call: BoundStreamCall<TOOLS, OUTPUT>,
  ): StreamResult<TOOLS, OUTPUT>
  generate<TOOLS extends ToolSet = ToolSet, OUTPUT extends Output = Output>(
    call: BoundGenerateCall<TOOLS, OUTPUT>,
  ): Promise<GenerateResult<TOOLS, OUTPUT>>
  /** OpenRouter's stored record of a generation, for the job that fills costs. */
  lookupGeneration(id: string): Promise<GenerationLookup>
}

export type GenerationLookup =
  | { found: false }
  | {
      found: true
      costUsd: number
      cancelled: boolean
      inputTokens: number | undefined
      outputTokens: number | undefined
      cachedTokens: number | undefined
      provider: string | undefined
    }

export type ModelClient = {
  stream<TOOLS extends ToolSet = ToolSet, OUTPUT extends Output = Output>(
    call: StreamCall<TOOLS, OUTPUT>,
  ): StreamResult<TOOLS, OUTPUT>
  generate<TOOLS extends ToolSet = ToolSet, OUTPUT extends Output = Output>(
    call: GenerateCall<TOOLS, OUTPUT>,
  ): Promise<GenerateResult<TOOLS, OUTPUT>>
  bind(preset: { record: ModelCallRecorder; scope?: Scope }): Bound
  /** OpenRouter's stored record of a generation: its cost and tokens, a few seconds after the call. */
  lookupGeneration(id: string): Promise<GenerationLookup>
}

export type ModelClientOptions = {
  config: Readonly<ModelConfig>
  logger: Logger
  sources: Sources<'openrouter'>
  /** Tests only: the model for an id, in place of OpenRouter. */
  languageModel?: (modelId: string) => LanguageModel
  /** Tests only: the `fetch` the provider sends requests with. */
  transport?: typeof fetch
}

function wrapped(
  base: LanguageModel,
  tap: LanguageModelMiddleware,
  guard: LanguageModelMiddleware | undefined,
): LanguageModel {
  return wrapLanguageModel({
    model: base as Parameters<typeof wrapLanguageModel>[0]['model'],
    middleware: guard === undefined ? [tap] : [guard, tap],
  })
}

/** Streamed results hold promises nobody may await; an abort rejects them. */
const QUIETED = [
  'content',
  'text',
  'reasoning',
  'reasoningText',
  'files',
  'sources',
  'toolCalls',
  'staticToolCalls',
  'dynamicToolCalls',
  'staticToolResults',
  'dynamicToolResults',
  'toolResults',
  'finishReason',
  'rawFinishReason',
  'usage',
  'totalUsage',
  'warnings',
  'steps',
  'finalStep',
  'request',
  'response',
  'responseMessages',
  'providerMetadata',
  'output',
  'outputPromise',
  'stoppedBy',
] as const

export const QUIETED_FIELDS: readonly string[] = QUIETED

function quiet(result: object): void {
  for (const name of QUIETED) {
    try {
      const pending = (result as Record<string, unknown>)[name]
      void Promise.resolve(pending).catch(() => undefined)
    } catch {
      // A field that throws on access has no promise to quiet.
    }
  }
}

export function createModelClient({
  config,
  logger,
  sources,
  languageModel,
  transport,
}: ModelClientOptions): ModelClient {
  const settings = modelSettings(config)
  const key = config.OPENROUTER_API_KEY
  const provider =
    key === undefined
      ? undefined
      : createOpenRouter({
          apiKey: key,
          compatibility: 'strict',
          ...(transport && { fetch: transport }),
        })

  function modelFor(modelId: string, scope: Scope): LanguageModel {
    if (languageModel !== undefined) return languageModel(modelId)
    if (provider === undefined) throw new ModelUnavailableError()
    return provider.chat(modelId, {
      usage: { include: true },
      reasoning: { effort: settings.effort },
      ...(scope.userId !== undefined && { user: scope.userId }),
      ...(scope.conversationId !== undefined && {
        extraBody: { session_id: scope.conversationId },
      }),
    })
  }

  type Raw = {
    purpose: Purpose
    scope?: Scope | undefined
    model?: string | undefined
    guardModel?: LanguageModelMiddleware | undefined
    record: ModelCallRecorder
    maxOutputTokens?: number | undefined
  }

  /** The model and limits every call gets, whichever function makes it. */
  function prepare({
    purpose,
    scope = {},
    model,
    guardModel,
    record,
    maxOutputTokens,
  }: Raw) {
    const modelId = model ?? settings.models[purpose]
    const row: ModelCallRow = {
      purpose,
      model: modelId,
      ...(scope.userId !== undefined && { userId: scope.userId }),
      ...(scope.conversationId !== undefined && {
        conversationId: scope.conversationId,
      }),
      ...(scope.messageId !== undefined && { messageId: scope.messageId }),
    }
    return {
      model: wrapped(
        modelFor(modelId, scope),
        recorderTap({ record, row, logger }),
        guardModel,
      ),
      maxOutputTokens: outputLimit(settings.maxOutputTokens, maxOutputTokens),
    }
  }

  function stream<TOOLS extends ToolSet, OUTPUT extends Output>(
    call: StreamCall<TOOLS, OUTPUT>,
  ): StreamResult<TOOLS, OUTPUT> {
    const { purpose, scope, model, guardModel, record, onError, ...rest } = call
    const result = streamText<TOOLS, Context, OUTPUT>({
      ...(rest as object),
      ...prepare({
        purpose,
        scope,
        model,
        guardModel,
        record,
        maxOutputTokens: call.maxOutputTokens,
      }),
      onError:
        onError === undefined
          ? ({ error }: { error: unknown }) => {
              logger.error(
                { err: toModelCallError(error) },
                'model stream failed',
              )
            }
          : ({ error }: { error: unknown }) =>
              onError({ error: toModelCallError(error) }),
    } as unknown as StreamOptions<TOOLS, OUTPUT>)
    quiet(result)
    return result
  }

  async function generate<TOOLS extends ToolSet, OUTPUT extends Output>(
    call: GenerateCall<TOOLS, OUTPUT>,
  ): Promise<GenerateResult<TOOLS, OUTPUT>> {
    const { purpose, scope, model, guardModel, record, ...rest } = call
    try {
      return await generateText<TOOLS, Context, OUTPUT>({
        ...(rest as object),
        ...prepare({
          purpose,
          scope,
          model,
          guardModel,
          record,
          maxOutputTokens: call.maxOutputTokens,
        }),
      } as unknown as GenerateOptions<TOOLS, OUTPUT>)
    } catch (error) {
      throw toModelCallError(error)
    }
  }

  function bind({
    record,
    scope = {},
  }: {
    record: ModelCallRecorder
    scope?: Scope
  }): Bound {
    return {
      stream: call =>
        stream({
          ...call,
          record,
          scope: { ...scope, ...call.scope },
        } as never),
      generate: call =>
        generate({
          ...call,
          record,
          scope: { ...scope, ...call.scope },
        } as never),
      lookupGeneration,
    }
  }

  async function lookupGeneration(id: string): Promise<GenerationLookup> {
    if (key === undefined) throw new ModelUnavailableError()
    try {
      const { data } = await sources.fetch(
        openrouter,
        'generation',
        { id },
        { headers: { authorization: `Bearer ${key}` } },
      )
      const record = data.data
      if (record.total_cost == null) return { found: false }
      return {
        found: true,
        costUsd: record.total_cost,
        cancelled: record.cancelled === true,
        inputTokens: record.tokens_prompt ?? undefined,
        outputTokens: record.tokens_completion ?? undefined,
        cachedTokens: record.native_tokens_cached ?? undefined,
        provider: record.provider_name ?? undefined,
      }
    } catch (error) {
      if (error instanceof SourceResponseError && error.status === 404) {
        return { found: false }
      }
      throw error
    }
  }

  return { stream, generate, bind, lookupGeneration }
}

export { ModelCallError }
