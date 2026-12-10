import type { Logger } from '@poe2/core'
import type { Db } from '@poe2/db'
import type { JobControl } from '@poe2/jobs'
import type { SourceName, Sources } from '@poe2/sources'
import { z } from 'zod'

/** Who is calling. It comes from the server, never from the model. */
export type ToolUser = { id: string; role: 'admin' | 'member' }

/** Process settings a tool reads; the server builds them once from its config. */
export type ToolSettings = {
  /** The most memories one user may keep. */
  memoryMaxEntries: number
}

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
  /** Lists and starts chat jobs; undefined without `DATABASE_URL`. */
  jobs: JobControl | undefined
  /** The chat conversation the call belongs to, set by the chat loop only. */
  conversationId?: string
  /** Process settings; the server fills them in. */
  settings?: ToolSettings
  /** The caller, when the transport knows one. */
  user?: ToolUser
  /** Aborts when the caller stops waiting; stopping is the handler's job. */
  signal?: AbortSignal
  /** The chat turn the call belongs to; set by the chat loop only. */
  turn?: ToolTurn
}

/** What a tool may check about the turn it runs in. */
export type ToolTurn = {
  /** The text of the user's latest message. */
  userText: string
  /** The results of the calls of this turn that finished before this one. */
  toolTexts(): readonly string[]
}

/** Where a tool is offered: the chat loop, the MCP and HTTP servers. */
export type Surface = 'chat' | 'mcp'

/** How long a call may take: `long` for a tool that waits on the network. */
export type TimeoutClass = 'short' | 'long'

export type ToolMeta = {
  /** Default: both surfaces. */
  offeredIn: readonly Surface[]
  /** The role a signed-in caller needs. Default: `member`. */
  role: 'admin' | 'member'
  /** Default: `short`. */
  timeout: TimeoutClass
}

export type Tool<
  S extends z.ZodObject = z.ZodObject,
  O extends z.ZodType = z.ZodType,
> = ToolMeta & ToolSpec<S, O>

export type ToolSpec<
  S extends z.ZodObject = z.ZodObject,
  O extends z.ZodType = z.ZodType,
> = Partial<ToolMeta> & {
  name: string
  description: string
  input: S
  /**
   * What the handler returns, in `@poe2/shapes`. The compiler checks the
   * handler against it; it is not parsed at runtime.
   */
  output: O
  handler(
    input: z.output<S>,
    ctx: ToolContext,
  ): z.input<O> | Promise<z.input<O>>
}

const DEFAULT_SURFACES: readonly Surface[] = ['chat', 'mcp']

export function defineTool<S extends z.ZodObject, O extends z.ZodType>(
  tool: ToolSpec<S, O>,
): Tool<S, O> {
  return {
    ...tool,
    offeredIn: tool.offeredIn ?? DEFAULT_SURFACES,
    role: tool.role ?? 'member',
    timeout: tool.timeout ?? 'short',
  }
}

/** A failure whose message is safe to show to the caller. */
export class ToolError extends Error {
  override name = 'ToolError'
}

/** The database, or a `ToolError` the caller can read when there is none. */
const NO_DATABASE =
  'This tool needs the database, and this server has none (DATABASE_URL is not set)'

export function requireDb(ctx: Pick<ToolContext, 'db'>): Db {
  if (ctx.db === undefined) throw new ToolError(NO_DATABASE)
  return ctx.db
}

const NO_USER = 'This tool needs a signed-in user, and this caller has none'

/** The caller, or a `ToolError` the caller can read when there is none. */
export function requireUser(ctx: Pick<ToolContext, 'user'>): ToolUser {
  if (ctx.user === undefined) throw new ToolError(NO_USER)
  return ctx.user
}

/** The job control, or a `ToolError` the caller can read when there is none. */
export function requireJobs(ctx: Pick<ToolContext, 'jobs'>): JobControl {
  if (ctx.jobs === undefined) throw new ToolError(NO_DATABASE)
  return ctx.jobs
}

export function toolJsonSchema(tool: Tool): Record<string, unknown> {
  return z.toJSONSchema(tool.input, { io: 'input' })
}
