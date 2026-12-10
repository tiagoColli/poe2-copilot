import { getToolName, isToolUIPart } from 'ai'
import type { DynamicToolUIPart, ToolUIPart } from 'ai'
import type { ReactNode } from 'react'
import { clip } from '../clip'

export type ToolPart = ToolUIPart | DynamicToolUIPart

export type RenderOutput = (part: ToolPart) => ReactNode

export function isToolPart(part: { type: string }): part is ToolPart {
  return isToolUIPart(part as never)
}

const RUNNING: ReadonlySet<string> = new Set([
  'input-streaming',
  'input-available',
  'approval-requested',
  'approval-responded',
])

function toolName(part: ToolPart): string {
  return getToolName(part)
}

function savedText(part: ToolPart): string | undefined {
  for (const value of [
    part.input,
    'output' in part ? part.output : undefined,
  ]) {
    if (typeof value === 'object' && value !== null) {
      const text = (value as { text?: unknown }).text
      if (typeof text === 'string' && text !== '') return text
    }
  }
  return undefined
}

function MemoryNote({ part }: { part: ToolPart }) {
  const text = savedText(part)
  return (
    <p className="text-sm">
      {text !== undefined && <span>Noted: {clip(text)} </span>}
      <a href="/memory" className="underline">
        See and delete notes
      </a>
    </p>
  )
}

/** The body of a finished call, until a card layer replaces it. */
export function defaultRenderOutput(part: ToolPart): ReactNode {
  if (part.state === 'output-error') {
    return <p className="text-sm text-destructive">{clip(part.errorText)}</p>
  }
  if (part.state === 'output-available') return <span>done</span>
  return null
}

/** One tool call: its name and state; every finished body goes to `renderOutput`. */
export function ToolCallRow({
  part,
  renderOutput = defaultRenderOutput,
}: {
  part: ToolPart
  renderOutput?: RenderOutput
}) {
  const name = toolName(part)
  const running = RUNNING.has(part.state)
  const finished =
    part.state === 'output-available' || part.state === 'output-error'
  const state = running
    ? 'running'
    : part.state === 'output-error'
      ? 'failed'
      : 'done'
  return (
    <div
      className="flex flex-col gap-1 rounded-md border px-3 py-2 text-sm"
      data-testid="tool-call"
      data-state={state}
    >
      <div className="flex items-center gap-2">
        <span className="font-mono">{name}</span>
        <span className="text-muted-foreground">{state}</span>
      </div>
      {name === 'memory_save' && <MemoryNote part={part} />}
      {finished && name !== 'memory_save' && renderOutput(part)}
      {finished &&
        name === 'memory_save' &&
        part.state === 'output-error' &&
        renderOutput(part)}
    </div>
  )
}
