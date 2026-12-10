import type { Logger } from '@poe2/core'
import type { Registry, RegisteredTool, ToolTurn, ToolUser } from '@poe2/tools'
import { jsonSchema, tool, type ToolSet } from 'ai'
import stringify from 'safe-stable-stringify'
import { failureText } from '../outcome-text.ts'
import { runTool, type ToolRuntime } from '../run-tool.ts'
import type { ChatLimits } from './limits.ts'

/** A tool failure whose message is what the model reads; it becomes a `tool-error` part. */
export class ChatToolError extends Error {
  override name = 'ChatToolError'
}

/** What the tools of one turn have done so far; the turn reads the failures. */
/** The tool outlived its class's time; told apart from a stop by which signal fired. */
class ToolTimeout extends Error {}

export type ToolState = {
  /** Runs of each identical call (tool and canonical input), counted before the run starts. */
  attempts: Map<string, number>
  failures: { tool: string; message: string }[]
  /** The results of the calls that finished, as text, for tools that check the turn. */
  results: string[]
}

export function newToolState(): ToolState {
  return { attempts: new Map(), failures: [], results: [] }
}

export type ChatToolsOptions = {
  registry: Registry
  runtime: ToolRuntime
  user?: ToolUser | undefined
  /** The conversation the tools run for; handed to each tool's context. */
  conversationId?: string | undefined
  /** The text of the user's latest message; handed to each tool's context. */
  userText?: string | undefined
  /** The caller's stop signal. */
  signal?: AbortSignal | undefined
  logger: Logger
  limits: ChatLimits
  state: ToolState
}

export const REPEAT_TEXT =
  'This exact call was already made twice in this turn. Use the earlier result or change the input.'

/** By code unit, so the order never depends on the machine's locale and the prompt-cache prefix is stable. */
function byName(a: RegisteredTool, b: RegisteredTool): number {
  if (a.name < b.name) return -1
  return a.name > b.name ? 1 : 0
}

function seconds(ms: number): string {
  return `${String(ms / 1000)} s`
}

/**
 * The registry's chat tools for the SDK. The registry validates the input
 * (the SDK is handed the JSON Schema only), `runTool` runs the handler, and
 * every failure is thrown as a `ChatToolError` the model can act on.
 */
export function chatToolSet({
  registry,
  runtime,
  user,
  conversationId,
  userText,
  signal,
  logger,
  limits,
  state,
}: ChatToolsOptions): ToolSet {
  const turn: ToolTurn | undefined =
    userText === undefined
      ? undefined
      : { userText, toolTexts: () => state.results }
  const tools: ToolSet = {}
  for (const registered of [...registry.offeredIn('chat')].sort(byName)) {
    const { name } = registered
    tools[name] = tool({
      description: registered.description,
      inputSchema: jsonSchema(registered.jsonSchema),
      execute: async (input: unknown, { abortSignal }) => {
        const key = `${name}\u0000${stringify(input) ?? 'undefined'}`
        const made = state.attempts.get(key) ?? 0
        if (made >= limits.toolAttempts) throw new ChatToolError(REPEAT_TEXT)
        state.attempts.set(key, made + 1)

        if (signal?.aborted) throw signal.reason
        if (abortSignal?.aborted) throw abortSignal.reason

        const fail = (message: string): never => {
          state.failures.push({ tool: name, message })
          throw new ChatToolError(message)
        }

        const timeoutMs = limits.toolTimeoutMs[registered.timeout]
        const timeout = AbortSignal.timeout(timeoutMs)
        const stops = [signal, abortSignal].filter(
          (candidate): candidate is AbortSignal => candidate !== undefined,
        )
        const merged = AbortSignal.any([...stops, timeout])
        let onAbort: (() => void) | undefined
        const cut = new Promise<never>((_, reject) => {
          onAbort = () => {
            const stopped = stops.some(stop => stop.aborted)
            reject(
              stopped || !timeout.aborted
                ? (merged.reason as Error)
                : new ToolTimeout(
                    `${name} did not answer within ${seconds(timeoutMs)}`,
                  ),
            )
          }
          merged.addEventListener('abort', onAbort, { once: true })
        })
        cut.catch(() => undefined)
        try {
          const outcome = await Promise.race([
            runTool(registry, name, input, {
              logger,
              transport: 'chat',
              runtime,
              ...(user && { user }),
              ...(conversationId !== undefined && { conversationId }),
              ...(turn && { turn }),
              signal: merged,
            }),
            cut,
          ])
          if (outcome.kind === 'ok') {
            state.results.push(stringify(outcome.value))
            return outcome.value
          }
          return fail(failureText(outcome))
        } catch (error) {
          if (error instanceof ToolTimeout) return fail(error.message)
          throw error
        } finally {
          if (onAbort) merged.removeEventListener('abort', onAbort)
        }
      },
    })
  }
  return tools
}
