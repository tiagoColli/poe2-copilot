import type { Logger } from '@poe2/core'
import { registry } from '@poe2/tools'
import { tool, type ToolSet } from 'ai'
import {
  runTool,
  type Outcome,
  type ToolRuntime,
} from '../../../apps/server/src/run-tool.ts'
import { standIns, type StandInOptions } from './stand-ins.ts'

/** The registry tools the chat offers; the job and import tools are admin only. */
export const CHAT_TOOL_NAMES: readonly string[] = [
  'ping',
  'league_state',
  'economy_leagues',
  'kb_search',
]

function valueOf(name: string, outcome: Outcome): unknown {
  switch (outcome.kind) {
    case 'ok':
      return outcome.value
    case 'tool_error':
      throw new Error(outcome.message)
    case 'invalid_input':
      throw new Error(
        `invalid input for ${name}: ${JSON.stringify(outcome.issues)}`,
      )
    case 'unknown_tool':
      throw new Error(`unknown tool: ${name}`)
    case 'failed':
      throw new Error(`${name} failed (request ${outcome.requestId})`)
  }
}

function chatTools(runtime: ToolRuntime, logger: Logger): ToolSet {
  const set: ToolSet = {}
  for (const name of CHAT_TOOL_NAMES) {
    const registered = registry.get(name)
    if (registered === undefined) {
      throw new Error(`registry has no tool ${name}`)
    }
    set[name] = tool({
      description: registered.description,
      inputSchema: registered.input,
      execute: async input =>
        valueOf(
          name,
          await runTool(registry, name, input, {
            logger,
            transport: 'http',
            runtime,
          }),
        ),
    })
  }
  return set
}

export type ToolSetOptions = {
  runtime: ToolRuntime
  logger: Logger
  standIn?: StandInOptions
  /** More tools, for one experiment. */
  extra?: ToolSet
}

/** The chat's registry tools plus the stand-ins: 25 tools. */
export function buildToolSet({
  runtime,
  logger,
  standIn,
  extra,
}: ToolSetOptions): ToolSet {
  const set = chatTools(runtime, logger)
  for (const [name, each] of Object.entries({
    ...standIns(standIn),
    ...extra,
  })) {
    if (name in set) throw new Error(`duplicate tool name: ${name}`)
    set[name] = each
  }
  return set
}
