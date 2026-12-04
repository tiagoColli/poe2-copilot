import { toolJsonSchema, type Tool, type ToolContext } from './define.ts'

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/

export type RegisteredTool = Tool & { jsonSchema: Record<string, unknown> }

export type Issue = { path: PropertyKey[]; message: string }

export type CallResult =
  | { kind: 'ok'; value: unknown }
  | { kind: 'invalid_input'; issues: Issue[] }
  | { kind: 'unknown_tool' }

export type Registry = {
  list: () => readonly RegisteredTool[]
  get: (name: string) => RegisteredTool | undefined
  call: (
    name: string,
    rawInput: unknown,
    ctx: ToolContext,
  ) => Promise<CallResult>
}

function register(tool: Tool): RegisteredTool {
  if (!TOOL_NAME.test(tool.name)) {
    throw new Error(`invalid tool name: ${tool.name}`)
  }
  try {
    return { ...tool, jsonSchema: toolJsonSchema(tool) }
  } catch (error) {
    throw new Error(`invalid input schema for tool: ${tool.name}`, {
      cause: error,
    })
  }
}

async function callTool(
  tool: RegisteredTool,
  rawInput: unknown,
  ctx: ToolContext,
): Promise<CallResult> {
  const parsed = tool.input.safeParse(rawInput)
  if (!parsed.success) {
    return {
      kind: 'invalid_input',
      issues: parsed.error.issues.map(({ path, message }) => ({
        path,
        message,
      })),
    }
  }
  return { kind: 'ok', value: await tool.handler(parsed.data, ctx) }
}

export function createRegistry(tools: readonly Tool[]): Registry {
  const byName = new Map<string, RegisteredTool>()
  for (const tool of tools) {
    if (byName.has(tool.name)) {
      throw new Error(`duplicate tool name: ${tool.name}`)
    }
    byName.set(tool.name, register(tool))
  }
  const list = Object.freeze([...byName.values()])

  return {
    list: () => list,
    get: name => byName.get(name),
    call: async (name, rawInput, ctx) => {
      const tool = byName.get(name)
      if (tool === undefined) return { kind: 'unknown_tool' }
      return callTool(tool, rawInput, ctx)
    },
  }
}
