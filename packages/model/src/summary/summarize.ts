import {
  checkSummary,
  digitRuns,
  type SummaryCheck,
  type SummaryIssue,
} from './check-summary.ts'
import {
  renderTranscript,
  type SummaryMessage,
  type TranscriptOptions,
} from './transcript.ts'

export const SKILLS_FOOTER_PREFIX =
  'Skills loaded earlier (load them again if needed):'

export type SummaryRequest = {
  system: string
  /** The one user message. */
  prompt: string
  abortSignal?: AbortSignal
}

/** What the model said and why it stopped; `length` means the text is cut. */
export type SummaryAnswer = { text: string; finishReason?: string | undefined }

/** The model call, as a function: the caller records and bills it. */
export type SummaryPort = (
  request: SummaryRequest,
) => Promise<string | SummaryAnswer>

export type SummaryKind = 'compaction' | 'conversation'

export type SummarizeInput = {
  kind: SummaryKind
  messages: readonly SummaryMessage[]
  /** The stored summary the new one replaces, with its footer if it has one. */
  previousSummary?: string | undefined
  loadedSkills?: readonly string[] | undefined
  port: SummaryPort
  signal?: AbortSignal | undefined
  /** Cap for the transcript, characters. */
  transcriptMaxChars?: number | undefined
}

export type SummarizeResult =
  { ok: true; text: string } | { ok: false; issues: SummaryIssue[] }

const COMMON_RULES = [
  'You write notes that another assistant reads in place of the earlier messages of a conversation about Path of Exile 2.',
  "Write plain sentences, not a transcript. Cover: the user's goal, the open question, decisions and preferences, the entities discussed with their ids exactly as written, and unresolved errors.",
  'Name things instead of counting them: never write numbers, prices, percentages or versions that the user did not write. Keep ids and dates exactly as written. Mark anything uncertain as unverified.',
  `Do not write a line that starts with "${SKILLS_FOOTER_PREFIX}".`,
]

const SYSTEMS: Record<SummaryKind, string> = {
  compaction: [...COMMON_RULES, 'Use at most 400 words.'].join('\n'),
  conversation: [
    ...COMMON_RULES,
    'The conversation has ended. Use at most 150 words.',
  ].join('\n'),
}

function splitFooter(summary: string | undefined): {
  body: string
  skills: string[]
} {
  if (summary === undefined) return { body: '', skills: [] }
  const skills: string[] = []
  const body = summary
    .split('\n')
    .filter(line => {
      if (!line.startsWith(SKILLS_FOOTER_PREFIX)) return true
      skills.push(
        ...line
          .slice(SKILLS_FOOTER_PREFIX.length)
          .split(',')
          .map(name => name.trim())
          .filter(name => name !== ''),
      )
      return false
    })
    .join('\n')
    .trim()
  return { body, skills }
}

function retryNote(check: Extract<SummaryCheck, { ok: false }>): string {
  const notes: string[] = []
  if (check.issues.includes('empty')) notes.push('The text was empty.')
  if (check.issues.includes('too-long')) notes.push('The text was too long.')
  if (check.issues.includes('truncated')) {
    notes.push('The text was cut off before it ended; write shorter notes.')
  }
  if (check.numbers.length > 0) {
    notes.push(
      `The text held numbers that are not allowed: ${check.numbers.join(', ')}.`,
    )
  }
  return `Your previous answer was refused. ${notes.join(' ')} Write the same notes again without them, naming things instead.`
}

/**
 * Asks the model for a summary and checks it in code: one retry naming the
 * offending numbers, then `ok: false`. A compaction summary ends with a footer
 * of the loaded specialists that code writes, never the model. Throws what the
 * port throws, and the signal's reason when it is aborted.
 */
export async function summarize(
  input: SummarizeInput,
): Promise<SummarizeResult> {
  const { kind, port, signal } = input
  const previous = splitFooter(input.previousSummary)
  const transcriptOptions: TranscriptOptions = {
    previousSummary: previous.body,
    loadedSkills: input.loadedSkills,
    ...(input.transcriptMaxChars !== undefined && {
      maxChars: input.transcriptMaxChars,
    }),
  }
  const {
    text: transcript,
    userNumbers,
    knownIds,
  } = renderTranscript(input.messages, transcriptOptions)
  const allowedNumbers = new Set([...userNumbers, ...digitRuns(previous.body)])
  const system = SYSTEMS[kind]
  const base = `${transcript}\n\nWrite the notes now.`

  let prompt = base
  let last: Extract<SummaryCheck, { ok: false }> | undefined
  for (let attempt = 0; attempt < 2; attempt += 1) {
    signal?.throwIfAborted()
    const answer = await port({
      system,
      prompt,
      ...(signal && { abortSignal: signal }),
    })
    const { text, finishReason } =
      typeof answer === 'string'
        ? { text: answer, finishReason: undefined }
        : answer
    const body = splitFooter(text).body
    const check: SummaryCheck =
      finishReason === 'length'
        ? { ok: false, issues: ['truncated'], numbers: [] }
        : checkSummary(body, { allowedNumbers, knownIds })
    if (check.ok) {
      const skills = [
        ...new Set([...previous.skills, ...(input.loadedSkills ?? [])]),
      ].sort()
      const footer =
        kind === 'compaction' && skills.length > 0
          ? `\n\n${SKILLS_FOOTER_PREFIX} ${skills.join(', ')}`
          : ''
      return { ok: true, text: `${body}${footer}` }
    }
    last = check
    prompt = `${base}\n\n${retryNote(check)}`
  }
  return { ok: false, issues: last?.issues ?? [] }
}
