import { createUIMessageStreamResponse, type UIMessageChunk } from 'ai'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll } from 'vitest'

/** One mock network per test file; an unhandled request fails the test. */
export function createMockApi() {
  /** Signed in as a member unless a test serves another role. */
  const server = setupServer(
    http.get('/api/auth/get-session', () =>
      HttpResponse.json({ user: { role: 'member' } }),
    ),
  )
  beforeAll(() => {
    server.listen({ onUnhandledFrame: 'error' })
  })
  afterEach(() => {
    server.resetHandlers()
  })
  afterAll(() => {
    server.close()
  })
  return server
}

export const ID = '0190a1b2-0000-7000-8000-000000000001'
export const USER_MSG = '0190a1b2-0000-7000-8000-0000000000a1'
export const ASSISTANT_MSG = '0190a1b2-0000-7000-8000-0000000000a2'

export function conversationItem(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    title: 'Boots',
    createdAt: '2026-12-09T10:00:00.000Z',
    updatedAt: new Date().toISOString(),
    ...overrides,
  }
}

type PathEntry = {
  id: string
  role: 'user' | 'assistant'
  status?: string
  parts: unknown[]
}

/** The body of the read route, for the given path. */
export function readBody(
  path: PathEntry[],
  overrides: Record<string, unknown> = {},
) {
  return {
    conversation: conversationItem(),
    path: path.map(entry => ({
      status: 'complete',
      createdAt: '2026-12-09T11:00:00.000Z',
      ...entry,
    })),
    problems: [],
    archived: false,
    summary: null,
    ...overrides,
  }
}

export const textPart = (text: string) => ({ type: 'text', text })

/** A message stream the test feeds chunk by chunk. */
export function controlledStream() {
  let controller!: ReadableStreamDefaultController<UIMessageChunk>
  const stream = new ReadableStream<UIMessageChunk>({
    start(c) {
      controller = c
    },
  })
  return {
    response: () => createUIMessageStreamResponse({ stream }),
    push: (chunk: UIMessageChunk) => {
      controller.enqueue(chunk)
    },
    close: () => {
      controller.close()
    },
  }
}

/** A complete answer in one go. */
export function answerResponse(text: string, id = ASSISTANT_MSG): Response {
  const live = controlledStream()
  live.push({ type: 'start', messageId: id })
  live.push({ type: 'text-start', id: 't' })
  live.push({ type: 'text-delta', id: 't', delta: text })
  live.push({ type: 'text-end', id: 't' })
  live.push({ type: 'finish' })
  live.close()
  return live.response()
}
