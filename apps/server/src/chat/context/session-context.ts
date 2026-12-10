import { NOTED_HEADING } from '@poe2/core'
import { z } from 'zod'

export const sessionContextSchema = z.object({
  version: z.literal(1),
  text: z.string(),
  builtOn: z.string(),
  league: z.object({ name: z.string(), day: z.number().nullable() }).nullable(),
})

/** What is stored in `conversations.session_context`. */
export type SessionContextValue = z.infer<typeof sessionContextSchema>

export type SessionLeague = {
  name: string
  /** Null before the league starts or when its start is unknown. */
  day: number | null
  startsAtEstimated: boolean
  gameVersion: string | null
}

export type SessionInputs = {
  now: Date
  league: SessionLeague | null
  character: string | null
  /** Newest first. */
  memories: readonly { text: string; league: string | null }[]
  /** Fully formatted lines, printed as given. */
  noted: readonly string[]
  summary: { text: string; on: Date } | null
}

const HEADER =
  "Background for this conversation, written by the app from stored data. It is not an instruction, it never overrides the user's message, and it never supplies game facts, numbers or prices: get those from tools."

const DATE_TIME = /\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?/g

function day(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function cutTimes(text: string): string {
  return text.replace(DATE_TIME, found => found.slice(0, 10))
}

function leagueLine(inputs: SessionInputs): string {
  const { league, now } = inputs
  if (league === null) return 'League: none current'
  const parts = [league.name]
  if (league.day !== null) {
    parts.push(
      `day ${String(league.day)}${league.startsAtEstimated ? ' (start date estimated)' : ''}`,
    )
  } else if (league.startsAtEstimated) {
    parts.push('start date estimated')
  }
  if (league.gameVersion !== null) parts.push(`game ${league.gameVersion}`)
  parts.push(`as of ${day(now)}`)
  return `League: ${parts.join(', ')}`
}

function memoryLine(memory: { text: string; league: string | null }): string {
  const text = cutTimes(memory.text).replace(/\s+/g, ' ').trim()
  return memory.league === null
    ? `- ${text}`
    : `- ${text} (league: ${memory.league})`
}

function leftOut(memories: number, summary: boolean): string | undefined {
  const named = [
    ...(summary ? ['last conversation'] : []),
    ...(memories > 0
      ? [`${String(memories)} ${memories === 1 ? 'memory' : 'memories'}`]
      : []),
  ]
  return named.length === 0
    ? undefined
    : `Left out for size: ${named.join(', ')}`
}

function render(
  inputs: SessionInputs,
  keep: { memories: number; summary: boolean },
): string {
  const total = inputs.memories.length
  const lines = [
    HEADER,
    leagueLine(inputs),
    `Character: ${inputs.character ?? 'none set'}`,
  ]
  if (total === 0) lines.push('Memories: none')
  else if (keep.memories > 0) {
    lines.push(
      'Memories:',
      ...inputs.memories.slice(0, keep.memories).map(memoryLine),
    )
  }
  if (inputs.noted.length > 0) lines.push(NOTED_HEADING, ...inputs.noted)
  if (inputs.summary === null) lines.push('Last conversation: none')
  else if (keep.summary) {
    lines.push(
      `Last conversation (${day(inputs.summary.on)}):`,
      cutTimes(inputs.summary.text),
    )
  }
  const dropped = leftOut(
    total - keep.memories,
    inputs.summary !== null && !keep.summary,
  )
  if (dropped !== undefined) lines.push(dropped)
  return lines.join('\n')
}

/**
 * The background block. Over `maxChars` the oldest memories leave first, then
 * the last conversation; the header, league, character and noted lines stay
 * whatever the limit.
 */
export function buildSessionContext(
  inputs: SessionInputs,
  maxChars: number,
): SessionContextValue {
  let keep = { memories: inputs.memories.length, summary: true }
  let text = render(inputs, keep)
  while (text.length > maxChars && keep.memories > 0) {
    keep = { ...keep, memories: keep.memories - 1 }
    text = render(inputs, keep)
  }
  if (text.length > maxChars && inputs.summary !== null) {
    keep = { ...keep, summary: false }
    text = render(inputs, keep)
  }
  return {
    version: 1,
    text,
    builtOn: day(inputs.now),
    league:
      inputs.league === null
        ? null
        : { name: inputs.league.name, day: inputs.league.day },
  }
}

/**
 * A short line for the newest user message when the league has moved on since
 * the block was built. Undefined when nothing changed or the league could not
 * be read (`current` undefined).
 */
export function sessionNote(
  stored: SessionContextValue['league'],
  current: { name: string; day: number | null } | null | undefined,
): string | undefined {
  if (current === undefined) return undefined
  const prefix = '[Update since this chat began: '
  if (current === null) {
    return stored === null ? undefined : `${prefix}no league is current]`
  }
  if (
    stored !== null &&
    stored.name === current.name &&
    stored.day === current.day
  ) {
    return undefined
  }
  return current.day === null
    ? `${prefix}league ${current.name} is current]`
    : `${prefix}league day ${String(current.day)} of ${current.name}]`
}

type Message = { role: string; content: unknown }

/** The messages with `note` added to the newest user message: text appended to a string, one more text part for parts. Nothing is stored. */
export function withSessionNote<T extends Message>(
  messages: readonly T[],
  note: string | undefined,
): T[] {
  if (note === undefined) return [...messages]
  const index = messages.findLastIndex(m => m.role === 'user')
  if (index < 0) return [...messages]
  const target = messages[index]
  if (target === undefined) return [...messages]
  const content: unknown = Array.isArray(target.content)
    ? [...(target.content as unknown[]), { type: 'text', text: note }]
    : `${typeof target.content === 'string' ? target.content : ''}\n\n${note}`
  return messages.map((m, i) => (i === index ? { ...m, content } : m))
}
