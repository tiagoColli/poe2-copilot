import { digitRuns, KNOWN_ID_MIN_CHARS } from './check-summary.ts'

/** The part of a stored message the transcript reads, without depending on the UI types. */
export type SummaryPart = {
  readonly type: string
  readonly [key: string]: unknown
}
export type SummaryMessage = { role: string; parts: readonly SummaryPart[] }

export const MESSAGE_MAX_CHARS = 2000
export const TOOL_INPUT_MAX_CHARS = 200
export const TRANSCRIPT_MAX_CHARS = 60_000
export const SUMMARY_HEADER = 'Previous summary:'

const LOAD_SKILL = 'tool-load_skill'

export type Transcript = {
  text: string
  /** Digit runs of the user's own text in the messages kept. */
  userNumbers: Set<string>
  /** Tokens of tool inputs and pasted item ids, which a summary may repeat with their digits. */
  knownIds: Set<string>
}

export type TranscriptOptions = {
  previousSummary?: string | undefined
  /** Specialists that were loaded; only these get a marker. */
  loadedSkills?: readonly string[] | undefined
  maxChars?: number
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined

function stringValues(value: unknown, into: string[] = []): string[] {
  if (typeof value === 'string') into.push(value)
  else if (Array.isArray(value)) for (const v of value) stringValues(v, into)
  else if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) stringValues(v, into)
  }
  return into
}

/** A pure digit string is a number, not an id: masking it would let a stale price through. */
const looksLikeId = (token: string) => /[\p{L}_:-]/u.test(token)

function idsOf(input: unknown): string[] {
  const ids: string[] = []
  for (const value of stringValues(input)) {
    const whole = value.trim()
    if (
      whole.length >= KNOWN_ID_MIN_CHARS &&
      whole.length <= 100 &&
      looksLikeId(whole)
    ) {
      ids.push(whole)
    }
    for (const token of whole.split(/\s+/)) {
      if (token.length >= KNOWN_ID_MIN_CHARS && looksLikeId(token)) {
        ids.push(token)
      }
    }
  }
  return ids
}

function originsOf(output: unknown): { sources: string[]; times: string[] } {
  const origins = record(output)?.['origins']
  const sources: string[] = []
  const times: string[] = []
  if (!Array.isArray(origins)) return { sources, times }
  for (const origin of origins) {
    const o = record(origin)
    if (typeof o?.['source'] === 'string' && !sources.includes(o['source'])) {
      sources.push(o['source'])
    }
    const time = o?.['fetchedAt'] ?? o?.['importedAt']
    if (typeof time === 'string' && !times.includes(time)) times.push(time)
  }
  return { sources, times }
}

function toolName(part: SummaryPart): string {
  if (part.type === 'dynamic-tool' && typeof part['toolName'] === 'string') {
    return part['toolName']
  }
  return part.type.slice('tool-'.length)
}

type Line = { text: string; ids: string[] }

function lineOf(
  part: SummaryPart,
  loadedSkills: readonly string[],
): Line | undefined {
  if (part.type === 'text' && typeof part['text'] === 'string') {
    return { text: part['text'], ids: [] }
  }
  if (part.type === 'data-pasted-item') {
    const id = record(part['data'])?.['id']
    return typeof id === 'string'
      ? { text: `[pasted item ${id}]`, ids: [id] }
      : undefined
  }
  if (part.type === LOAD_SKILL) {
    const name = record(part['output'])?.['name']
    return typeof name === 'string' && loadedSkills.includes(name)
      ? { text: `[skill loaded: ${name}]`, ids: [] }
      : undefined
  }
  if (part.type.startsWith('tool-') || part.type === 'dynamic-tool') {
    if (part['state'] !== 'output-available') return undefined
    const { sources, times } = originsOf(part['output'])
    const input = JSON.stringify(part['input'] ?? null)
    const pieces = [
      'tool',
      toolName(part),
      typeof part['toolCallId'] === 'string' ? part['toolCallId'] : '',
      sources.join(','),
      times.join(','),
      input.slice(0, TOOL_INPUT_MAX_CHARS),
    ].filter(piece => piece !== '')
    return { text: `[${pieces.join(' ')}]`, ids: idsOf(part['input']) }
  }
  return undefined
}

type Block = { text: string; numbers: string[]; ids: string[] }

function blockOf(
  message: SummaryMessage,
  loadedSkills: readonly string[],
): Block | undefined {
  const lines: string[] = []
  const ids: string[] = []
  const numbers: string[] = []
  for (const part of message.parts) {
    const line = lineOf(part, loadedSkills)
    if (line === undefined) continue
    lines.push(line.text)
    ids.push(...line.ids)
    if (message.role === 'user' && part.type === 'text') {
      numbers.push(...digitRuns(line.text))
    }
  }
  if (lines.length === 0) return undefined
  const label = message.role === 'user' ? 'User' : 'Assistant'
  return {
    text: `${label}: ${lines.join('\n').slice(0, MESSAGE_MAX_CHARS)}`,
    numbers,
    ids,
  }
}

/**
 * The text the summarizer reads: what was said, one line per tool call (never
 * its result, never reasoning), a marker per loaded specialist and a pasted
 * item as its id. When it is over the cap, the oldest messages go first and
 * the previous summary stays.
 */
export function renderTranscript(
  messages: readonly SummaryMessage[],
  options: TranscriptOptions = {},
): Transcript {
  const {
    previousSummary,
    loadedSkills = [],
    maxChars = TRANSCRIPT_MAX_CHARS,
  } = options
  const head =
    previousSummary === undefined || previousSummary === ''
      ? ''
      : `${SUMMARY_HEADER}\n${previousSummary}`
  const blocks = messages.flatMap(message => {
    const block = blockOf(message, loadedSkills)
    return block === undefined ? [] : [block]
  })
  const size = (kept: readonly Block[]) =>
    kept.reduce((sum, b) => sum + b.text.length + 2, head.length)
  let start = 0
  while (
    start < blocks.length - 1 &&
    size(blocks.slice(start)) - 2 > maxChars
  ) {
    start += 1
  }
  const kept = blocks.slice(start)
  return {
    text: [head, ...kept.map(b => b.text)]
      .filter(part => part !== '')
      .join('\n\n'),
    userNumbers: new Set(kept.flatMap(b => b.numbers)),
    knownIds: new Set(kept.flatMap(b => b.ids)),
  }
}
