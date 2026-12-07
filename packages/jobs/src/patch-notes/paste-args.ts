import { stat } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { ACCEPTED_HOSTS, matchPatchNoteTitle } from './rules.ts'

export const MAX_PASTE_BYTES = 2 * 1024 * 1024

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

function readDate(raw: string): { date: Date; dateOnly: boolean } {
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

function formatOf(file: string): PasteArgs['format'] {
  const extension = extname(file).toLowerCase()
  if (extension === '.html' || extension === '.htm') return 'html'
  if (extension === '.md') return 'markdown'
  throw new PasteArgsError('--file must end in .html, .htm or .md')
}

async function checkFile(file: string): Promise<void> {
  const info = await stat(file).catch(() => undefined)
  if (info === undefined || !info.isFile()) {
    throw new PasteArgsError(`--file not found: ${file}`)
  }
  if (info.size === 0) throw new PasteArgsError(`--file is empty: ${file}`)
  if (info.size > MAX_PASTE_BYTES) {
    throw new PasteArgsError(
      `--file is larger than ${String(MAX_PASTE_BYTES)} bytes: ${file}`,
    )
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
  { cwd }: { cwd: string },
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
  const { date, dateOnly } = readDate(required(values.date, 'date'))
  const file = resolve(cwd, required(values.file, 'file'))
  const format = formatOf(file)
  await checkFile(file)
  return {
    threadId,
    host,
    title,
    label: match.label,
    date,
    dateOnly,
    file,
    format,
    replace: values.replace,
  }
}
