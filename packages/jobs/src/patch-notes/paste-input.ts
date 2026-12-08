import type { RawStore } from '@poe2/core'
import { z } from 'zod'
import type { PasteData } from './paste-job.ts'
import { ACCEPTED_HOSTS, isNoteTime, matchPatchNoteTitle } from './rules.ts'

export const MAX_PASTE_BYTES = 1_000_000

export type PasteField = 'url' | 'title' | 'date' | 'body'

export type PasteIssue = { field: PasteField; message: string }

export class PasteInputError extends Error {
  override name = 'PasteInputError'
  readonly issues: readonly PasteIssue[]

  constructor(issues: readonly PasteIssue[]) {
    super(issues.map(issue => `${issue.field} ${issue.message}`).join('; '))
    this.issues = issues
  }
}

export type PasteFields = {
  threadId: number
  host: string
  title: string
  label: string
  date: Date
  dateOnly: boolean
}

export type PasteInput = PasteFields & {
  format: 'html' | 'markdown'
  bytes: Buffer
  replace: boolean
}

const THREAD_PATH = /^\/forum\/view-thread\/(\d+)\/?$/
const POST_PATH = /^\/forum\/view-post\/\d+\/?$/
const isoTime = z.iso.datetime({ offset: true })
const isoDate = z.iso.date()

type Checked<T> = { value: T } | { issue: string }

function checkUrl(raw: string): Checked<{ threadId: number; host: string }> {
  const url = URL.parse(raw)
  if (url === null) return { issue: `is not a URL: ${raw}` }
  if (url.protocol !== 'https:') return { issue: 'must start with https://' }
  const host = url.hostname.toLowerCase()
  if (!ACCEPTED_HOSTS.has(host)) {
    return {
      issue: `must be on ${[...ACCEPTED_HOSTS].join(', ')}, not ${host}`,
    }
  }
  if (POST_PATH.test(url.pathname)) {
    return {
      issue:
        'must be the thread URL (…/forum/view-thread/<id>), not a post URL',
    }
  }
  const id = THREAD_PATH.exec(url.pathname)?.[1]
  const threadId = Number(id)
  if (id === undefined || !Number.isSafeInteger(threadId) || threadId < 1) {
    return {
      issue: 'must be a thread URL: https://<host>/forum/view-thread/<id>',
    }
  }
  return { value: { threadId, host } }
}

function checkTitle(raw: string): Checked<{ title: string; label: string }> {
  const title = raw.trim().replace(/\s+/g, ' ')
  if (title === '') return { issue: 'is required' }
  const match = matchPatchNoteTitle(title)
  if (match === null) {
    return { issue: `is not a PoE2 patch-note title: ${title}` }
  }
  return { value: { title, label: match.label } }
}

function parseDate(raw: string): { date: Date; dateOnly: boolean } | undefined {
  if (isoDate.safeParse(raw).success) {
    return { date: new Date(`${raw}T00:00:00Z`), dateOnly: true }
  }
  if (isoTime.safeParse(raw).success) {
    const date = new Date(raw)
    if (!Number.isNaN(date.getTime())) return { date, dateOnly: false }
  }
  return undefined
}

function checkDate(
  raw: string,
  now: Date,
): Checked<{ date: Date; dateOnly: boolean }> {
  if (raw.trim() === '') return { issue: 'is required' }
  const parsed = parseDate(raw)
  if (parsed === undefined) {
    return {
      issue: `must be YYYY-MM-DD or an ISO time with Z or an offset, not ${raw}`,
    }
  }
  if (!isNoteTime(parsed.date, now)) {
    return {
      issue: `must be between 2024-12-01 and a day from now, not ${raw}`,
    }
  }
  return { value: parsed }
}

/** The thread URL, title and date of a pasted note, checked together: every problem is listed, in field order. */
export function checkPasteFields(
  { url, title, date }: { url: string; title: string; date: string },
  now: Date,
): PasteFields | { issues: PasteIssue[] } {
  const issues: PasteIssue[] = []
  const checkedUrl: Checked<{ threadId: number; host: string }> =
    url.trim() === '' ? { issue: 'is required' } : checkUrl(url)
  const checkedTitle = checkTitle(title)
  const checkedDate = checkDate(date, now)
  if ('issue' in checkedUrl) {
    issues.push({ field: 'url', message: checkedUrl.issue })
  }
  if ('issue' in checkedTitle) {
    issues.push({ field: 'title', message: checkedTitle.issue })
  }
  if ('issue' in checkedDate) {
    issues.push({ field: 'date', message: checkedDate.issue })
  }
  if (
    'issue' in checkedUrl ||
    'issue' in checkedTitle ||
    'issue' in checkedDate
  ) {
    return { issues }
  }
  return { ...checkedUrl.value, ...checkedTitle.value, ...checkedDate.value }
}

/** The body of a pasted note: not empty, at most `MAX_PASTE_BYTES` bytes. */
export function checkPasteBody(bytes: Buffer): { issues: PasteIssue[] } {
  if (bytes.length > MAX_PASTE_BYTES) {
    return {
      issues: [
        {
          field: 'body',
          message: `is larger than ${String(MAX_PASTE_BYTES)} bytes`,
        },
      ],
    }
  }
  if (bytes.toString('utf8').trim() === '') {
    return { issues: [{ field: 'body', message: 'is empty' }] }
  }
  return { issues: [] }
}

export function checkPasteInput(
  input: {
    url: string
    title: string
    date: string
    format: PasteInput['format']
    body: Buffer
    replace: boolean
  },
  now: Date,
): PasteInput | { issues: PasteIssue[] } {
  const fields = checkPasteFields(input, now)
  const { issues: bodyIssues } = checkPasteBody(input.body)
  const issues = [...('issues' in fields ? fields.issues : []), ...bodyIssues]
  if ('issues' in fields || issues.length > 0) return { issues }
  return {
    ...fields,
    format: input.format,
    bytes: input.body,
    replace: input.replace,
  }
}

/** The job data of a stored paste. */
export function pasteJobData(
  input: Pick<
    PasteInput,
    'threadId' | 'host' | 'title' | 'date' | 'dateOnly' | 'format' | 'replace'
  >,
  rawHash: string,
): PasteData {
  return {
    rawHash,
    format: input.format,
    threadId: input.threadId,
    host: input.host,
    title: input.title,
    date: input.date.toISOString(),
    dateOnly: input.dateOnly,
    replace: input.replace,
  }
}

/** Puts the pasted body in the raw store and returns its hash. */
export function storePasteBody(
  rawStore: RawStore,
  input: Pick<PasteInput, 'label' | 'format' | 'bytes'>,
): Promise<string> {
  return rawStore.put('manual', 'patch-note', input.label, input.bytes, {
    contentType: input.format === 'html' ? 'text/html' : 'text/markdown',
  })
}
