import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SnapshotAgent, type Dispatcher } from 'undici'
import { z } from 'zod'
import { isSecureUrl } from './url.ts'

/**
 * SnapshotAgent stores exactly the request headers it matches on, and an
 * empty list means "match every header", so this list is never empty.
 */
export const SNAPSHOT_REQUEST_HEADERS: readonly string[] = ['accept']

export const SNAPSHOT_RESPONSE_HEADERS: readonly string[] = [
  'content-type',
  'etag',
  'last-modified',
  'cache-control',
  'age',
]

const headersSchema = z.record(
  z.string(),
  z.union([z.string(), z.array(z.string())]),
)

const responseSchema = z.looseObject({
  statusCode: z.number(),
  headers: headersSchema,
  body: z.string(),
  trailers: headersSchema.optional(),
})

const entrySchema = z.looseObject({
  request: z.looseObject({
    method: z.string(),
    url: z.string(),
    headers: headersSchema,
    body: z.string().optional(),
  }),
  responses: z.array(responseSchema),
})

const fileSchema = z.array(
  z.looseObject({ hash: z.string().min(1), snapshot: entrySchema }),
)

type SnapshotHeaders = Record<string, string | string[]>

export type SnapshotResponse = {
  statusCode: number
  headers: SnapshotHeaders
  body: string
  trailers?: SnapshotHeaders | undefined
}

export type SnapshotEntry = {
  request: {
    method: string
    url: string
    headers: SnapshotHeaders
    body?: string | undefined
  }
  responses: SnapshotResponse[]
}

/** One entry of a snapshot file, with the file it was read from. */
export type SnapshotFileEntry = {
  file: string
  hash: string
  snapshot: SnapshotEntry
}

export type SaveResult = { saved: true } | { saved: false; reason: string }

/** The statuses a fixture may hold: 404 only for a request declared to answer it. */
export type SnapshotStatus = 200 | 404

const FILE_STATUSES: readonly number[] = [200, 404]

export type SaveOptions = {
  /** The one status the recording must have. Default 200. */
  status?: SnapshotStatus
  /**
   * Replaces the recorded body before the size and secret checks, such as to
   * keep only the records a test uses. A throw saves nothing.
   */
  transformBody?: (body: Buffer) => Buffer
}

export type SnapshotRecorder = {
  dispatcher: Dispatcher
  /** Saves what was recorded since the last save, then forgets it. */
  save(file: string, options?: SaveOptions): Promise<SaveResult>
  close(): Promise<void>
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
const MAX_BODY_BYTES = 5 * 1024 * 1024
const TOO_LARGE = 'larger than 5 MB'

function isTooLarge(body: string): boolean {
  return Buffer.byteLength(body, 'base64') > MAX_BODY_BYTES
}

function isBase64(text: string): boolean {
  return text.length % 4 === 0 && BASE64.test(text)
}

function urlProblems(url: string): string[] {
  const parsed = URL.parse(url)
  if (parsed === null) return ['request URL is not valid']
  return [
    ...(isSecureUrl(url) ? [] : ['request URL is not https']),
    ...(parsed.username === '' && parsed.password === ''
      ? []
      : ['request URL holds credentials']),
  ]
}

function notIn(allowed: readonly string[], headers: object): string[] {
  return Object.keys(headers).filter(
    name => !allowed.includes(name.toLowerCase()),
  )
}

function contentEncoding(response: SnapshotResponse): string | undefined {
  const entry = Object.entries(response.headers).find(
    ([name]) => name.toLowerCase() === 'content-encoding',
  )
  return entry === undefined ? undefined : String(entry[1])
}

function shapeProblem(
  entries: readonly SnapshotEntry[],
  status: SnapshotStatus,
): string | undefined {
  if (entries.length === 0) return 'recorded no request'
  const [entry] = entries
  if (entries.length > 1 || entry === undefined) {
    return `recorded ${String(entries.length)} requests`
  }
  const [response] = entry.responses
  if (entry.responses.length !== 1 || response === undefined) {
    const statuses = entry.responses.map(each => each.statusCode).join(', ')
    return `recorded ${String(entry.responses.length)} responses (${statuses})`
  }
  if (response.statusCode !== status) {
    return `status ${String(response.statusCode)}`
  }
  const encoding = contentEncoding(response)
  return encoding === undefined
    ? undefined
    : `the response is compressed (content-encoding: ${encoding})`
}

/** Why a recording must not be saved, or undefined when it may be. */
export function recordingProblem(
  entries: readonly SnapshotEntry[],
  status: SnapshotStatus = 200,
): string | undefined {
  return (
    shapeProblem(entries, status) ??
    (entries.some(entry =>
      entry.responses.some(response => isTooLarge(response.body)),
    )
      ? `the response body is ${TOO_LARGE}`
      : undefined)
  )
}

function transformRecordedBody(
  entries: readonly SnapshotEntry[],
  transformBody: (body: Buffer) => Buffer,
): void {
  for (const entry of entries) {
    entry.responses = entry.responses.map(response => ({
      ...response,
      body: transformBody(Buffer.from(response.body, 'base64')).toString(
        'base64',
      ),
    }))
  }
}

export function trimForStorage<E extends SnapshotEntry>(entry: E): E {
  return {
    ...entry,
    responses: entry.responses.map(response => ({
      ...response,
      headers: Object.fromEntries(
        Object.entries(response.headers).filter(([name]) =>
          SNAPSHOT_RESPONSE_HEADERS.includes(name.toLowerCase()),
        ),
      ),
      trailers: {},
    })),
  }
}

function responseProblems(
  response: SnapshotResponse,
  statuses: readonly number[],
): string[] {
  return [
    ...(statuses.includes(response.statusCode)
      ? []
      : [`status ${String(response.statusCode)}`]),
    ...notIn(SNAPSHOT_RESPONSE_HEADERS, response.headers).map(
      name => `response header not allowed: ${name}`,
    ),
    ...Object.keys(response.trailers ?? {}).map(
      name => `trailer not allowed: ${name}`,
    ),
    ...(isBase64(response.body) ? [] : ['body is not base64']),
    ...(isTooLarge(response.body) ? [`body is ${TOO_LARGE}`] : []),
  ]
}

function methodProblems({ method, body }: SnapshotEntry['request']): string[] {
  const hasBody = (body ?? '') !== ''
  if (method === 'GET') return hasBody ? ['GET request with a body'] : []
  if (method === 'POST') return hasBody ? [] : ['POST request without a body']
  return [`method ${method}`]
}

function entryProblems(
  { request, responses }: SnapshotEntry,
  statuses: readonly number[],
): string[] {
  return [
    ...methodProblems(request),
    ...urlProblems(request.url),
    ...notIn(SNAPSHOT_REQUEST_HEADERS, request.headers).map(
      name => `request header not allowed: ${name}`,
    ),
    ...(responses.length === 1
      ? []
      : [`expected 1 response, found ${String(responses.length)}`]),
    ...responses.flatMap(response => responseProblems(response, statuses)),
  ]
}

/** Every rule a parsed snapshot file breaks. Empty when it breaks none. */
export function snapshotFileProblems(parsed: unknown): string[] {
  const file = fileSchema.safeParse(parsed)
  if (!file.success) {
    const [issue] = file.error.issues
    return [
      ['not a snapshot list', issue?.path.join('.'), issue?.message]
        .filter(part => part !== undefined && part !== '')
        .join(': '),
    ]
  }
  if (file.data.length === 0) return ['no entry']
  return [
    ...(file.data.length === 1
      ? []
      : [`expected 1 entry, found ${String(file.data.length)}`]),
    ...file.data.flatMap(({ snapshot }) =>
      entryProblems(snapshot, FILE_STATUSES),
    ),
  ]
}

function forbiddenForms(forbidden: readonly string[]): string[] {
  return forbidden
    .filter(value => value !== '')
    .flatMap(value => [
      value.toLowerCase(),
      value.toLowerCase().replaceAll('/', '\\/'),
      encodeURIComponent(value).toLowerCase(),
    ])
}

function keptHeaderValues(response: SnapshotResponse): string[] {
  return Object.entries(response.headers)
    .filter(([name]) => SNAPSHOT_RESPONSE_HEADERS.includes(name.toLowerCase()))
    .flatMap(([, value]) => value)
}

function forbiddenProblem(
  entries: readonly SnapshotEntry[],
  forbidden: readonly string[],
): string | undefined {
  const forms = forbiddenForms(forbidden)
  const holds = (text: string) => {
    const lower = text.toLowerCase()
    return forms.some(form => lower.includes(form))
  }
  const refused = (where: string) =>
    `the recorded ${where} holds a value that must not be stored`
  for (const { request, responses } of entries) {
    if (holds(request.url)) return refused('URL')
    if (holds(request.body ?? '')) return refused('request body')
    for (const response of responses) {
      if (keptHeaderValues(response).some(holds)) {
        return refused('response header')
      }
      if (holds(Buffer.from(response.body, 'base64').toString('utf8'))) {
        return refused('body')
      }
    }
  }
  return undefined
}

function storedProblem(
  entries: readonly SnapshotEntry[],
  status: SnapshotStatus,
): string | undefined {
  const problems = entries
    .map(trimForStorage)
    .flatMap(entry => entryProblems(entry, [status]))
  return problems.length === 0 ? undefined : problems.join('; ')
}

/**
 * `forbidden` lists values that must never reach a file, such as the contact
 * sent in the User-Agent. A recording is refused when its URL, its body or a
 * response header it keeps holds one, in any letter case, as it is,
 * JSON-escaped or percent-encoded.
 */
export function createSnapshotRecorder({
  forbidden = [],
}: { forbidden?: readonly string[] } = {}): SnapshotRecorder {
  const agent = new SnapshotAgent({
    mode: 'record',
    matchHeaders: [...SNAPSHOT_REQUEST_HEADERS],
  })
  return {
    dispatcher: agent,
    async save(file, { transformBody, status = 200 } = {}) {
      const live = agent.getRecorder().getSnapshots() as SnapshotEntry[]
      try {
        if (
          transformBody !== undefined &&
          shapeProblem(live, status) === undefined
        ) {
          transformRecordedBody(live, transformBody)
        }
        const reason =
          recordingProblem(live, status) ??
          forbiddenProblem(live, forbidden) ??
          storedProblem(live, status)
        if (reason !== undefined) return { saved: false, reason }
        for (const entry of live) Object.assign(entry, trimForStorage(entry))
        await agent.saveSnapshots(file)
        return { saved: true }
      } finally {
        agent.clearSnapshots()
      }
    },
    close: () => agent.close(),
  }
}

async function readSnapshotFile(file: string): Promise<unknown> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    const code = (error as { code?: unknown }).code
    throw new Error(`snapshot file ${file} cannot be read (${String(code)})`, {
      cause: error,
    })
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error(`snapshot file ${file} is not valid JSON`)
  }
}

function checkedEntries(file: string, parsed: unknown): SnapshotFileEntry[] {
  const problems = snapshotFileProblems(parsed)
  if (problems.length > 0) {
    throw new Error(
      `snapshot file ${file} breaks the fixture rules: ${problems.join('; ')}`,
    )
  }
  return (parsed as { hash: string; snapshot: SnapshotEntry }[]).map(
    ({ hash, snapshot }) => ({ file, hash, snapshot }),
  )
}

/**
 * Reads several snapshot files, each held to the fixture rules. A request
 * found in two files is refused, naming both.
 */
export async function readSnapshotEntries(
  files: readonly string[],
): Promise<SnapshotFileEntry[]> {
  const entries: SnapshotFileEntry[] = []
  for (const file of files) {
    entries.push(...checkedEntries(file, await readSnapshotFile(file)))
  }
  checkRepeats(entries)
  return entries
}

function checkRepeats(entries: readonly SnapshotFileEntry[]): void {
  const seen = new Map<string, string>()
  for (const { file, hash, snapshot } of entries) {
    const first = seen.get(hash)
    if (first !== undefined) {
      const { method, url } = snapshot.request
      throw new Error(
        `the request ${method} ${url} is in two snapshot files: ${first}, ${file}`,
      )
    }
    seen.set(hash, file)
  }
}

async function loadPlayback(file: string): Promise<SnapshotAgent> {
  const agent = new SnapshotAgent({
    mode: 'playback',
    snapshotPath: file,
    matchHeaders: [...SNAPSHOT_REQUEST_HEADERS],
  })
  try {
    await agent.loadSnapshots()
  } catch (error) {
    await agent.close()
    throw error
  }
  return agent
}

async function playbackOfEntries(
  entries: readonly SnapshotFileEntry[],
): Promise<Dispatcher> {
  if (entries.length === 0) throw new Error('no snapshot entry to replay')
  checkRepeats(entries)
  const dir = await mkdtemp(join(tmpdir(), 'poe2-playback-'))
  const removeDir = () => rm(dir, { recursive: true, force: true })
  try {
    const file = join(dir, 'snapshots.json')
    await writeFile(
      file,
      JSON.stringify(entries.map(({ hash, snapshot }) => ({ hash, snapshot }))),
    )
    const agent = await loadPlayback(file)
    const closeAgent: () => Promise<void> = agent.close.bind(agent)
    return Object.assign(agent, {
      close: async () => {
        try {
          await closeAgent()
        } finally {
          await removeDir()
        }
      },
    })
  } catch (error) {
    await removeDir()
    throw error
  }
}

/**
 * A dispatcher that replays one snapshot file, or the entries read from
 * several with `readSnapshotEntries`, and never touches the network. A
 * request it does not hold fails with "No snapshot found".
 */
export async function createPlaybackAgent(
  source: string | readonly SnapshotFileEntry[],
): Promise<Dispatcher> {
  if (typeof source !== 'string') return playbackOfEntries(source)
  checkedEntries(source, await readSnapshotFile(source))
  return loadPlayback(source)
}
