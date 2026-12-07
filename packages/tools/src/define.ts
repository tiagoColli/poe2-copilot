import type { Logger } from '@poe2/core'
import type { Db } from '@poe2/db'
import type { SourceName, Sources } from '@poe2/sources'
import { z } from 'zod'

/**
 * What a handler gets from the server. A tool reaches a source through
 * `sources` and the database through `db`; it never builds a client or a pool.
 */
export type ToolContext = {
  logger: Logger
  requestId: string
  sources: Sources<SourceName>
  /** Undefined when the server runs without `DATABASE_URL`. */
  db: Db | undefined
}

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

/** The database, or a `ToolError` the caller can read when there is none. */
export function requireDb(ctx: Pick<ToolContext, 'db'>): Db {
  if (ctx.db === undefined) {
    throw new ToolError(
      'This tool needs the database, and this server has none (DATABASE_URL is not set)',
    )
  }
  return ctx.db
}

export function toolJsonSchema(tool: Tool): Record<string, unknown> {
  return z.toJSONSchema(tool.input, { io: 'input' })
}
