import { open } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { ACCEPTED_HOSTS, matchPatchNoteTitle } from './rules.ts'

export const MAX_PASTE_BYTES = 2 * 1024 * 1024

const EARLIEST_DATE = new Date('2024-12-01T00:00:00Z')
const DAY_MS = 24 * 60 * 60 * 1000

export const PASTE_USAGE =
  'usage: pnpm patch-note:add --url https://www.pathofexile.com/forum/view-thread/<id> --title "<thread title>" --date <YYYY-MM-DD | ISO time with offset> --file <note.html | note.md> [--replace]'

export class PasteArgsError extends Error {
  override name = 'PasteArgsError'
}

export type PasteArgs = {
  threadId: number
  host: string
  title: string
  label: string
  date: Date
  dateOnly: boolean
  file: string
  format: 'html' | 'markdown'
  /** The file as read, at most `MAX_PASTE_BYTES`. */
  bytes: Buffer
  replace: boolean
}

const THREAD_PATH = /^\/forum\/view-thread\/(\d+)\/?$/
const POST_PATH = /^\/forum\/view-post\/\d+\/?$/
const isoTime = z.iso.datetime({ offset: true })
const isoDate = z.iso.date()

function readUrl(raw: string): { threadId: number; host: string } {
  const url = URL.parse(raw)
  if (url === null) throw new PasteArgsError(`--url is not a URL: ${raw}`)
  if (url.protocol !== 'https:') {
    throw new PasteArgsError('--url must start with https://')
  }
  const host = url.hostname.toLowerCase()
  if (!ACCEPTED_HOSTS.has(host)) {
    throw new PasteArgsError(
      `--url must be on ${[...ACCEPTED_HOSTS].join(', ')}, not ${host}`,
    )
  }
  if (POST_PATH.test(url.pathname)) {
    throw new PasteArgsError(
      'give the thread URL (…/forum/view-thread/<id>), not a post URL',
    )
  }
  const id = THREAD_PATH.exec(url.pathname)?.[1]
  const threadId = Number(id)
  if (id === undefined || !Number.isSafeInteger(threadId) || threadId < 1) {
    throw new PasteArgsError(
      '--url must be a thread URL: https://<host>/forum/view-thread/<id>',
    )
  }
  return { threadId, host }
}

function parseDate(raw: string): { date: Date; dateOnly: boolean } {
  if (isoDate.safeParse(raw).success) {
    return { date: new Date(`${raw}T00:00:00Z`), dateOnly: true }
  }
  if (isoTime.safeParse(raw).success) {
    const date = new Date(raw)
    if (!Number.isNaN(date.getTime())) return { date, dateOnly: false }
  }
  throw new PasteArgsError(
    `--date must be YYYY-MM-DD or an ISO time with Z or an offset, not ${raw}`,
  )
}

function readDate(raw: string, now: Date): { date: Date; dateOnly: boolean } {
  const parsed = parseDate(raw)
  const time = parsed.date.getTime()
  if (time < EARLIEST_DATE.getTime() || time > now.getTime() + DAY_MS) {
    throw new PasteArgsError(
      `--date must be between 2024-12-01 and a day from now, not ${raw}`,
    )
  }
  return parsed
}

function formatOf(file: string): PasteArgs['format'] {
  const extension = extname(file).toLowerCase()
  if (extension === '.html' || extension === '.htm') return 'html'
  if (extension === '.md') return 'markdown'
  throw new PasteArgsError('--file must end in .html, .htm or .md')
}

async function readPaste(file: string): Promise<Buffer> {
  const handle = await open(file, 'r').catch(() => undefined)
  if (handle === undefined)
    throw new PasteArgsError(`--file not found: ${file}`)
  try {
    if (!(await handle.stat()).isFile()) {
      throw new PasteArgsError(`--file is not a file: ${file}`)
    }
    const buffer = Buffer.alloc(MAX_PASTE_BYTES + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        length,
        buffer.length - length,
      )
      if (bytesRead === 0) break
      length += bytesRead
    }
    if (length > MAX_PASTE_BYTES) {
      throw new PasteArgsError(
        `--file is larger than ${String(MAX_PASTE_BYTES)} bytes: ${file}`,
      )
    }
    const bytes = Buffer.from(buffer.subarray(0, length))
    if (bytes.toString('utf8').trim() === '') {
      throw new PasteArgsError(`--file is empty: ${file}`)
    }
    return bytes
  } finally {
    await handle.close()
  }
}

function required(value: string | undefined, flag: string): string {
  if (value === undefined || value.trim() === '') {
    throw new PasteArgsError(`--${flag} is required`)
  }
  return value
}

/** The paste command's flags, checked. Throws `PasteArgsError` on any problem. */
export async function parsePasteArgs(
  argv: readonly string[],
  { cwd, now = new Date() }: { cwd: string; now?: Date },
): Promise<PasteArgs> {
  let values
  try {
    ;({ values } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        url: { type: 'string' },
        title: { type: 'string' },
        date: { type: 'string' },
        file: { type: 'string' },
        replace: { type: 'boolean', default: false },
      },
    }))
  } catch (error) {
    throw new PasteArgsError(
      error instanceof Error ? error.message : String(error),
    )
  }
  const { threadId, host } = readUrl(required(values.url, 'url'))
  const title = required(values.title, 'title').trim().replace(/\s+/g, ' ')
  const match = matchPatchNoteTitle(title)
  if (match === null) {
    throw new PasteArgsError(`--title is not a PoE2 patch-note title: ${title}`)
  }
  const { date, dateOnly } = readDate(required(values.date, 'date'), now)
  const file = resolve(cwd, required(values.file, 'file'))
  const format = formatOf(file)
  const bytes = await readPaste(file)
  return {
    threadId,
    host,
    title,
    label: match.label,
    date,
    dateOnly,
    file,
    format,
    bytes,
    replace: values.replace,
  }
}
