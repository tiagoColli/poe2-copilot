import { createLogger, type Logger } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import type { Sources } from '@poe2/sources'
import type {
  ModelCallPatch,
  ModelCallRecorder,
  ModelCallRow,
} from './record-types.ts'
import type { ModelConfig } from './settings.ts'

export const KEY = 'sk-or-test-key-3f9a1c'

export const baseConfig: ModelConfig = {
  OPENROUTER_API_KEY: KEY,
  MODEL_CHAT: 'x/chat',
  MODEL_TITLE: 'x/title',
  MODEL_SUMMARY: 'x/summary',
  MODEL_MEMORY: 'x/memory',
  MODEL_REASONING_EFFORT: 'low',
  MODEL_MAX_OUTPUT_TOKENS: 4000,
}

export function testLogger(): { logger: Logger; out: Capture } {
  const out = capture()
  return {
    out,
    logger: createLogger(
      { level: 'debug', nodeEnv: 'test', secrets: { OPENROUTER_API_KEY: KEY } },
      out.stream,
    ),
  }
}

export const noSources: Sources<'openrouter'> = {
  fetch: () => Promise.reject(new Error('no sources in this test')),
  fetchRaw: () => Promise.reject(new Error('no sources in this test')),
  parse: () => {
    throw new Error('no sources in this test')
  },
}

export type Row = ModelCallRow & ModelCallPatch & { id: string }

/** A recorder that keeps its rows in memory, in the order they were opened. */
export function memoryRecorder() {
  const rows: Row[] = []
  const recorder: ModelCallRecorder = {
    open: row => {
      const id = `row-${String(rows.length + 1)}`
      rows.push({ ...row, id })
      return Promise.resolve(id)
    },
    update: (id, patch) => {
      const row = rows.find(candidate => candidate.id === id)
      if (row === undefined) return Promise.reject(new Error(`no row ${id}`))
      Object.assign(row, patch)
      return Promise.resolve()
    },
  }
  return { rows, recorder }
}

type Chunk = Record<string, unknown>

function sse(chunks: Chunk[]): string {
  return [
    ...chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`),
    'data: [DONE]\n\n',
  ].join('')
}

/** The chunks of a one-text answer, as OpenRouter streams it. */
export function textAnswer({
  id = 'gen-1',
  text = 'Hello',
  cost = 0.0001,
  provider = 'Anthropic',
}: {
  id?: string
  text?: string
  cost?: number
  provider?: string
} = {}): string {
  const base = {
    id,
    object: 'chat.completion.chunk',
    created: 1,
    model: 'x/chat',
    provider,
  }
  return sse([
    {
      ...base,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: text },
          finish_reason: null,
        },
      ],
    },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    {
      ...base,
      choices: [],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 5,
        total_tokens: 15,
        cost,
        prompt_tokens_details: { cached_tokens: 4 },
        completion_tokens_details: { reasoning_tokens: 0 },
      },
    },
  ])
}

export type SentRequest = {
  url: string
  headers: Headers
  body: Record<string, unknown>
}

/** A `fetch` that records each request body and answers with `answer(n)`. */
export function stubTransport(
  answer: (n: number) => string = () => textAnswer(),
) {
  const sent: SentRequest[] = []
  const transport: typeof fetch = (input, init) => {
    const body = JSON.parse(
      typeof init?.body === 'string' ? init.body : '{}',
    ) as Record<string, unknown>
    sent.push({
      url: input instanceof Request ? input.url : input.toString(),
      headers: new Headers(init?.headers),
      body,
    })
    return Promise.resolve(
      new Response(answer(sent.length - 1), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
    )
  }
  return { sent, transport }
}
