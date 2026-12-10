import type { Registry, RegisteredTool } from '@poe2/tools'
import {
  McpServer,
  type CallToolResult,
  type StandardSchemaWithJSON,
} from '@modelcontextprotocol/server'
import { failureText } from './outcome-text.ts'
import { runTool, type Outcome, type RunToolOptions } from './run-tool.ts'

function passthrough(tool: RegisteredTool): StandardSchemaWithJSON {
  const schema = tool.jsonSchema
  return {
    '~standard': {
      version: 1,
      vendor: 'poe2',
      validate: value => ({ value }),
      jsonSchema: { input: () => schema, output: () => schema },
    },
  }
}

function text(value: string, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: value }],
    ...(isError && { isError: true }),
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function toCallToolResult(outcome: Outcome): CallToolResult {
  switch (outcome.kind) {
    case 'ok':
      return {
        ...text(JSON.stringify(outcome.value)),
        ...(isPlainObject(outcome.value) && {
          structuredContent: outcome.value,
        }),
      }
    default:
      return text(failureText(outcome), true)
  }
}

export function toMcpServer(
  registry: Registry,
  options: RunToolOptions,
): McpServer {
  const server = new McpServer({ name: 'poe2', version: '0.0.0' })
  for (const tool of registry.offeredIn('mcp')) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: passthrough(tool) },
      async (args: unknown) =>
        toCallToolResult(await runTool(registry, tool.name, args, options)),
    )
  }
  return server
}
