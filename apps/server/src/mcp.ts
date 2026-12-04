import type { Logger } from '@poe2/core'
import type { Registry, RegisteredTool } from '@poe2/tools'
import {
  McpServer,
  type CallToolResult,
  type StandardSchemaWithJSON,
} from '@modelcontextprotocol/server'
import { runTool, type Outcome, type Transport } from './run-tool.ts'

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
    case 'invalid_input': {
      const issues = outcome.issues.map(
        issue =>
          `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`,
      )
      return text(`Invalid input: ${issues.join('; ')}`, true)
    }
    case 'unknown_tool':
      return text('Unknown tool', true)
    case 'tool_error':
      return text(outcome.message, true)
    case 'failed':
      return text(`Tool failed (requestId ${outcome.requestId})`, true)
  }
}

export function toMcpServer(
  registry: Registry,
  { logger, transport }: { logger: Logger; transport: Transport },
): McpServer {
  const server = new McpServer({ name: 'poe2', version: '0.0.0' })
  for (const tool of registry.list()) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: passthrough(tool) },
      async (args: unknown) =>
        toCallToolResult(
          await runTool(registry, tool.name, args, { logger, transport }),
        ),
    )
  }
  return server
}
