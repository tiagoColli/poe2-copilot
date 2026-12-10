import type { ServerResponse } from 'node:http'
import { pipeUIMessageStreamToResponse, type UIMessageChunk } from 'ai'
import type { TurnResult } from './run-turn.ts'

/** The longest the stream stays silent: Fly's proxy may close an idle connection. */
export const KEEP_ALIVE_MS = 10_000

/**
 * Added to the SDK's own stream headers (event stream, no cache, no buffering
 * by nginx-style proxies). `Content-Encoding: none` is what Fly asks for to
 * stop its proxy compressing or buffering the response.
 */
export const STREAM_HEADERS = {
  'Content-Encoding': 'none',
  'Cache-Control': 'no-cache, no-transform',
}

/**
 * The events, plus one `error` chunk at the end when the turn failed without
 * the stream having carried one (a refusal before the model was reached).
 */
export function withFinalError(
  events: ReadableStream<UIMessageChunk>,
  done: Promise<TurnResult>,
): ReadableStream<UIMessageChunk> {
  const reader = events.getReader()
  let sawError = false
  return new ReadableStream<UIMessageChunk>({
    async pull(controller) {
      const next = await reader.read()
      if (!next.done) {
        if (next.value.type === 'error') sawError = true
        controller.enqueue(next.value)
        return
      }
      const result = await done
      if (result.status === 'error' && !sawError) {
        controller.enqueue({
          type: 'error',
          errorText: result.message ?? 'Something went wrong. Try again.',
        })
      }
      controller.close()
    },
    cancel: reason => reader.cancel(reason),
  })
}

/**
 * Sends the events as the AI SDK's message stream. The turn does not depend
 * on this response: the loop drains its own copy, so a closed connection ends
 * only this reader.
 */
export function streamTurn({
  events,
  response,
  keepAliveMs = KEEP_ALIVE_MS,
}: {
  events: ReadableStream<UIMessageChunk>
  response: ServerResponse
  keepAliveMs?: number
}): void {
  pipeUIMessageStreamToResponse({
    response,
    stream: events,
    keepAliveMs,
    headers: STREAM_HEADERS,
  }).catch(() => undefined)
}
