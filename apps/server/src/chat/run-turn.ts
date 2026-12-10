import type { Logger } from '@poe2/core'
import type { Bound } from '@poe2/model'
import type { Registry, ToolUser } from '@poe2/tools'
import {
  isStepCount,
  pruneMessages,
  toUIMessageStream,
  type FinishReason,
  type ModelMessage,
  type UIMessage,
  type UIMessageChunk,
  type UIMessageStreamOptions,
} from 'ai'
import type { ToolRuntime } from '../run-tool.ts'
import {
  classifyModelError,
  describeModelError,
  type ErrorReason,
} from './errors.ts'
import type { ChatLimits } from './limits.ts'
import {
  guardModel,
  type ModelCallHooks,
  type ModelCallRecord,
} from './model-guard.ts'
import { chatToolSet, newToolState } from './tools.ts'

/** The model client's `stream`, bound to the turn's user, conversation and message (the only caller of the SDK). */
export type BoundStream = Bound['stream']

export type TurnOptions = {
  stream: BoundStream
  /** The system prompt. */
  instructions: NonNullable<Parameters<BoundStream>[0]['instructions']>
  /** Earlier messages plus the new user message, as model messages (reasoning of earlier turns is dropped here). */
  history: ModelMessage[]
  /** The stored messages the UI stream continues. */
  originalMessages: UIMessage[]
  toolbox: {
    registry: Registry
    runtime: ToolRuntime
    user?: ToolUser
    conversationId?: string
  }
  limits: ChatLimits
  ui?: {
    /** The id of the assistant message the stream's `start` chunk carries. */
    messageId?: string
    onStepEnd?: UIMessageStreamOptions<UIMessage>['onStepEnd']
    messageMetadata?: UIMessageStreamOptions<UIMessage>['messageMetadata']
    /** Default: false. */
    sendReasoning?: boolean
  }
  hooks?: ModelCallHooks
  /** The stop signal. */
  signal?: AbortSignal
  logger: Logger
}

export type TurnResult = {
  status: 'complete' | 'stopped' | 'interrupted' | 'error'
  reason?: ErrorReason
  /** Safe to show, when the status is `error`. */
  message?: string
  /** A refusal's own code, such as `spend_cap`. */
  code?: string
  /** Everything produced, also when the turn was stopped or failed. */
  parts: UIMessage['parts']
  finishReason?: FinishReason
  wrapUp?: 'tool_rounds' | 'tool_failures'
  toolFailures: { tool: string; message: string }[]
  modelCalls: ModelCallRecord[]
}

type WrapUp = NonNullable<TurnResult['wrapUp']>

export function wrapUpMessage(
  reason: WrapUp,
  failures: readonly { tool: string; message: string }[],
): string {
  const base =
    'Tools are now turned off for this answer. Answer the user from what you already have, and say plainly what you could not find out.'
  if (reason === 'tool_rounds') return base
  const failed = failures
    .map(({ tool, message }) => `${tool}: ${message}`)
    .join('; ')
  return `${base} These tool calls failed, so say which sources were unavailable: ${failed}.`
}

/** The text of the newest user message of the history; empty when it has none. */
function latestUserText(history: readonly ModelMessage[]): string {
  const message = history.findLast(candidate => candidate.role === 'user')
  if (message === undefined) return ''
  if (typeof message.content === 'string') return message.content
  return message.content
    .flatMap(part => (part.type === 'text' ? [part.text] : []))
    .join('\n')
}

function emptyStream(): ReadableStream<UIMessageChunk> {
  return new ReadableStream({
    start: controller => {
      controller.close()
    },
  })
}

function failedStart(
  error: unknown,
  logger: Logger,
): { events: ReadableStream<UIMessageChunk>; done: Promise<TurnResult> } {
  logger.error({ err: describeModelError(error) }, 'model call failed')
  const { reason, message, code } = classifyModelError(error)
  return {
    events: emptyStream(),
    done: Promise.resolve({
      status: 'error',
      reason,
      message,
      ...(code !== undefined && { code }),
      parts: [],
      toolFailures: [],
      modelCalls: [],
    }),
  }
}

type End = Parameters<
  NonNullable<UIMessageStreamOptions<UIMessage>['onEnd']>
>[0]

/**
 * Runs one turn: the model answers, asks for tools, gets their results, and
 * answers again, within the limits. It reads no database and knows no HTTP.
 * Read `events` to stream the answer; `done` resolves either way.
 */
export function runTurn(options: TurnOptions): {
  events: ReadableStream<UIMessageChunk>
  done: Promise<TurnResult>
} {
  const { limits, logger, signal, toolbox, ui, hooks = {} } = options
  if (signal?.aborted) {
    return {
      events: emptyStream(),
      done: Promise.resolve({
        status: 'stopped',
        parts: [],
        toolFailures: [],
        modelCalls: [],
      }),
    }
  }

  const state = newToolState()
  const records: ModelCallRecord[] = []
  const guard = guardModel({
    limit: limits.modelCalls,
    logger,
    hooks: {
      ...(hooks.beforeModelCall && { beforeModelCall: hooks.beforeModelCall }),
      afterModelCall: record => {
        records.push(record)
        return hooks.afterModelCall?.(record)
      },
    },
  })
  const tools = chatToolSet({
    registry: toolbox.registry,
    runtime: toolbox.runtime,
    ...(toolbox.user && { user: toolbox.user }),
    ...(toolbox.conversationId !== undefined && {
      conversationId: toolbox.conversationId,
    }),
    userText: latestUserText(options.history),
    ...(signal && { signal }),
    logger,
    limits,
    state,
  })

  let wrapUp: WrapUp | undefined
  let streamError: unknown
  let sawError = false
  let end: End | undefined

  let result: ReturnType<BoundStream>
  try {
    result = options.stream({
      purpose: 'chat',
      guardModel: guard.middleware,
      instructions: options.instructions,
      messages: pruneMessages({
        messages: options.history,
        reasoning: 'all',
      }),
      tools,
      stopWhen: isStepCount(limits.toolRounds + 1),
      toolCallConcurrency: limits.toolConcurrency,
      timeout: {
        totalMs: limits.turnTimeoutMs,
        firstChunkMs: limits.modelCallTimeoutMs,
        chunkMs: limits.modelCallTimeoutMs,
      },
      ...(signal && { abortSignal: signal }),
      prepareStep: ({ stepNumber, messages }) => {
        const failed = state.failures.length >= limits.toolFailures
        const rounds = stepNumber >= limits.toolRounds
        const lastCall = limits.modelCalls - guard.attempts() <= 1
        if (!failed && !rounds && !lastCall) return undefined
        wrapUp = failed ? 'tool_failures' : 'tool_rounds'
        return {
          toolChoice: 'none',
          messages: [
            ...messages,
            {
              role: 'user',
              content: wrapUpMessage(wrapUp, state.failures),
            },
          ],
        }
      },
      onError: ({ error }) => {
        logger.error({ err: describeModelError(error) }, 'model call failed')
      },
    })
  } catch (error) {
    return failedStart(error, logger)
  }

  const messageId = ui?.messageId
  const uiStream = toUIMessageStream({
    stream: result.stream,
    tools,
    originalMessages: options.originalMessages,
    ...(messageId !== undefined && { generateMessageId: () => messageId }),
    ...(ui?.onStepEnd && { onStepEnd: ui.onStepEnd }),
    ...(ui?.messageMetadata && { messageMetadata: ui.messageMetadata }),
    sendReasoning: ui?.sendReasoning ?? false,
    redactToolErrors: false,
    onError: error => {
      sawError = true
      streamError ??= error
      return classifyModelError(error).message
    },
    onEnd: event => {
      end = event
    },
  })

  const [events, drain] = uiStream.tee()
  const done = (async (): Promise<TurnResult> => {
    const reader = drain.getReader()
    try {
      let next = await reader.read()
      while (!next.done) next = await reader.read()
    } catch (error) {
      sawError = true
      streamError ??= error
    }
    await guard.settled()
    return assemble()
  })()

  function assemble(): TurnResult {
    const base = {
      parts: end?.responseMessage.parts ?? [],
      ...(end?.finishReason !== undefined && {
        finishReason: end.finishReason,
      }),
      ...(wrapUp !== undefined && { wrapUp }),
      toolFailures: [...state.failures],
      modelCalls: records,
    }
    if (signal?.aborted) return { status: 'stopped', ...base }
    if (end?.isAborted === true) {
      return {
        status: 'error',
        reason: 'timeout',
        message: 'The answer took too long and was stopped. Please try again.',
        ...base,
      }
    }
    if (guard.cutToolArguments()) {
      return { status: 'interrupted', reason: 'cut_stream', ...base }
    }
    const finishReason = end?.finishReason
    if (
      sawError ||
      finishReason === 'error' ||
      end?.outcome.status === 'failed'
    ) {
      const classified = classifyModelError(streamError)
      return {
        status: 'error',
        reason: classified.reason,
        message: classified.message,
        ...(classified.code !== undefined && { code: classified.code }),
        ...base,
      }
    }
    if (
      finishReason === undefined ||
      finishReason === 'other' ||
      finishReason === 'interrupted'
    ) {
      return { status: 'interrupted', reason: 'cut_stream', ...base }
    }
    return { status: 'complete', ...base }
  }

  return { events, done }
}
