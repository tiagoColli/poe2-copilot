// The one place the evals import the chat loop, the prompt and the model
// client. Everything else sees `runChatTurn` and `skillAllowedTools`.
// Imports go by package name: a relative import into another project fails
// `tsc -b` with TS6307.
import {
  createLogger,
  findPastedItems,
  toMessageParts,
  type MessagePart,
  loadConfig,
  loadedSkills,
  loggerSettings,
  type Config,
  type Logger,
} from '@poe2/core'
import {
  createModelClient,
  type Bound,
  type ModelCallPatch,
  type ModelCallRecorder,
  type ModelCallRow,
} from '@poe2/model'
import {
  buildSystemPrompt,
  chatLimits,
  modelHistory,
  runTurn,
  type ChatLimits,
  type ToolRuntime,
} from '@poe2/server/chat'
import { defaultSkillCatalog, type Registry, type ToolUser } from '@poe2/tools'
import type { LanguageModel, ModelMessage } from 'ai'
import type { Transcript } from './transcript.ts'

type Row = ModelCallRow & ModelCallPatch

/** Keeps calls in memory so their cost can be read: no database row is written (R1). */
export function memoryRecorder(): {
  recorder: ModelCallRecorder
  rows: () => Row[]
} {
  const rows = new Map<string, Row>()
  return {
    recorder: {
      open: row => {
        const id = String(rows.size + 1)
        rows.set(id, { ...row })
        return Promise.resolve(id)
      },
      update: (id, patch) => {
        Object.assign(rows.get(id) ?? {}, patch)
        return Promise.resolve()
      },
    },
    rows: () => [...rows.values()],
  }
}

const offlineSources = {
  fetch: () => Promise.reject(new Error('the model client has no sources')),
  fetchRaw: () => Promise.reject(new Error('the model client has no sources')),
  parse: () => {
    throw new Error('the model client has no sources')
  },
}

export type EvalModel = {
  bound: Bound
  config: Config
  logger: Logger
  /** What the calls made through `bound` cost so far, from the in-memory recorder. */
  cost: () => number
  /** Calls that reported no cost (a failed call included): the cost above is then a lower bound. */
  unknownCostCalls: () => number
}

/** The real model client over an in-memory recorder; `languageModel` replaces the provider in tests. */
export function createEvalModel(
  env: Record<string, string | undefined>,
  languageModel?: (modelId: string) => LanguageModel,
): EvalModel {
  const config = loadConfig({ HTTP_CONTACT: 'evals@example.com', ...env })
  const logger = createLogger(
    loggerSettings({ ...config, LOG_LEVEL: 'silent' }),
  )
  const { recorder, rows } = memoryRecorder()
  const bound = createModelClient({
    config,
    logger,
    sources: offlineSources,
    ...(languageModel && { languageModel }),
  }).bind({ record: recorder })
  return {
    bound,
    config,
    logger,
    cost: () => rows().reduce((sum, row) => sum + (row.cost ?? 0), 0),
    unknownCostCalls: () => rows().filter(row => row.cost === undefined).length,
  }
}

export type RunInput = {
  message: string
  /** A session block, sent as a leading user message as the chat does (E5-22). */
  session?: string
  registry: Registry
  runtime: ToolRuntime
  user?: ToolUser
  conversationId?: string
}

type Part = { type: string; [key: string]: unknown }

function textOf(parts: readonly Part[]): string {
  return parts
    .flatMap(part => (part.type === 'text' ? [String(part['text'])] : []))
    .join('')
}

function toolCallsOf(parts: readonly Part[]): Transcript['toolCalls'] {
  return parts
    .filter(part => part.type.startsWith('tool-') && 'toolCallId' in part)
    .map(part => {
      const ok = part['state'] === 'output-available'
      return {
        name: part.type.slice('tool-'.length),
        input: part['input'],
        result: ok ? part['output'] : part['errorText'],
        ok,
      }
    })
}

/**
 * The parts the chat stores for a typed message: pasted items become item
 * parts that hold an id and a summary, as the server's paste intake does.
 */
export function messageParts(
  message: string,
  config: Pick<Config, 'CHAT_PASTE_MAX_ITEM_CHARS' | 'CHAT_PASTE_MAX_ITEMS'>,
): MessagePart[] {
  const found = findPastedItems(message, {
    maxItemChars: config.CHAT_PASTE_MAX_ITEM_CHARS,
    maxItems: config.CHAT_PASTE_MAX_ITEMS,
  })
  if (!found.ok) return [{ type: 'text', text: message }]
  const ids = found.segments.flatMap(segment =>
    segment.type === 'item' ? [crypto.randomUUID()] : [],
  )
  const parts = toMessageParts(found.segments, ids)
  return parts.length === 0 ? [{ type: 'text', text: message }] : parts
}

export type ChatRunner = (input: RunInput) => Promise<Transcript>

/**
 * Runs one message through the chat's own loop, prompt and history builder,
 * with the registry and runtime of the case. A turn that fails to run becomes
 * `{ error }`, never an exception.
 */
export async function createChatRunner(model: EvalModel): Promise<ChatRunner> {
  const catalog = await defaultSkillCatalog()
  const instructions = buildSystemPrompt(catalog.index)
  const limits: ChatLimits = chatLimits(model.config)
  return async input => {
    const base = { message: input.message, answer: '' }
    try {
      const history = await modelHistory([
        { role: 'user', parts: messageParts(input.message, model.config) },
      ])
      const withSession: ModelMessage[] =
        input.session === undefined
          ? history
          : [{ role: 'user', content: input.session }, ...history]
      const { events, done } = runTurn({
        stream: call => model.bound.stream(call),
        instructions,
        history: withSession,
        originalMessages: [],
        toolbox: {
          registry: input.registry,
          runtime: input.runtime,
          ...(input.user && { user: input.user }),
          ...(input.conversationId !== undefined && {
            conversationId: input.conversationId,
          }),
        },
        limits,
        logger: model.logger,
      })
      void events.pipeTo(new WritableStream())
      const result = await done
      const parts = result.parts as Part[]
      const transcript: Transcript = {
        ...base,
        answer: textOf(parts),
        toolCalls: toolCallsOf(parts),
        loadedSkills: loadedSkills(parts),
        calls: result.modelCalls.map(call => ({
          inputTokens: call.inputTokens ?? 0,
          outputTokens: call.outputTokens ?? 0,
          ...(typeof call.costUsd === 'number' && { cost: call.costUsd }),
        })),
      }
      if (result.status === 'error') {
        return { ...transcript, error: result.message ?? result.status }
      }
      return transcript
    } catch (error) {
      return {
        ...base,
        toolCalls: [],
        loadedSkills: [],
        calls: [],
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }
}

/** The registry names each specialist's `allowed-tools` map to, from the chat's own catalog. */
export async function skillAllowedTools(): Promise<Map<string, string[]>> {
  const catalog = await defaultSkillCatalog()
  return new Map(catalog.index.map(entry => [entry.name, entry.allowedTools]))
}
