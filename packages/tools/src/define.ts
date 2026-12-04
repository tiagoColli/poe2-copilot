import type { Logger } from '@poe2/core'
import { z } from 'zod'

export type ToolContext = { logger: Logger; requestId: string }

export type Tool<S extends z.ZodObject = z.ZodObject> = {
  name: string
  description: string
  input: S
  handler(input: z.output<S>, ctx: ToolContext): unknown
}

export function defineTool<S extends z.ZodObject>(tool: Tool<S>): Tool<S> {
  return tool
}

/** A failure whose message is safe to show to the caller. */
export class ToolError extends Error {
  override name = 'ToolError'
}

export function toolJsonSchema(tool: Tool): Record<string, unknown> {
  return z.toJSONSchema(tool.input, { io: 'input' })
}
