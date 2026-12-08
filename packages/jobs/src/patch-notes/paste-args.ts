import { open } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { checkPasteFields, MAX_PASTE_BYTES } from './paste-input.ts'

export { MAX_PASTE_BYTES }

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
  const fields = checkPasteFields(
    {
      url: values.url ?? '',
      title: values.title ?? '',
      date: values.date ?? '',
    },
    now,
  )
  if ('issues' in fields) {
    const [issue] = fields.issues
    throw new PasteArgsError(
      `--${issue?.field ?? 'url'} ${issue?.message ?? ''}`,
    )
  }
  const file = resolve(cwd, required(values.file, 'file'))
  const format = formatOf(file)
  const bytes = await readPaste(file)
  return {
    ...fields,
    file,
    format,
    bytes,
    replace: values.replace,
  }
}
