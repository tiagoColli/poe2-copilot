import type { ServerResponse } from 'node:http'
import type { UIMessageChunk } from 'ai'
import { z } from 'zod'
import { ApiError, type ApiRoute } from './api.ts'
import { KEEP_ALIVE_MS, streamTurn } from './turn-stream.ts'

export const STREAM_CHECK_DEFAULTS = { silentMs: 40_000, totalMs: 90_000 }
export const STREAM_CHECK_LIMITS = { silentMs: 120_000, totalMs: 180_000 }

const clamped = (max: number, fallback: number) =>
  z.coerce
    .number()
    .int()
    .min(0)
    .default(fallback)
    .transform(value => Math.min(value, max))

const query = z.object({
  silentMs: clamped(
    STREAM_CHECK_LIMITS.silentMs,
    STREAM_CHECK_DEFAULTS.silentMs,
  ),
  totalMs: clamped(STREAM_CHECK_LIMITS.totalMs, STREAM_CHECK_DEFAULTS.totalMs),
})

export { query as streamCheckQuery }

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })
}

/** Scripted chunks: `silentMs` of nothing, then a word every second until `totalMs`. */
function scripted(
  silentMs: number,
  totalMs: number,
  signal: AbortSignal,
): ReadableStream<UIMessageChunk> {
  return new ReadableStream<UIMessageChunk>({
    async start(controller) {
      controller.enqueue({ type: 'start', messageId: 'stream-check' })
      controller.enqueue({ type: 'text-start', id: 't1' })
      await wait(silentMs, signal)
      const until = Date.now() + Math.max(totalMs - silentMs, 0)
      while (!signal.aborted && Date.now() < until) {
        controller.enqueue({ type: 'text-delta', id: 't1', delta: 'word ' })
        await wait(Math.min(1000, Math.max(until - Date.now(), 0)), signal)
      }
      controller.enqueue({ type: 'text-end', id: 't1' })
      controller.enqueue({ type: 'finish' })
      controller.close()
    },
  })
}

/**
 * `GET /api/admin/stream-check`: a response that is silent for a while and
 * then streams, through the same helper as the chat, with no model and no
 * database. An admin uses it on the deployed app to see that the proxy
 * neither compresses nor buffers nor cuts the stream. One check at a time.
 */
export function streamCheckRoute(
  options: { keepAliveMs?: number } = {},
): ApiRoute<unknown> {
  let active = false
  return {
    method: 'GET',
    pattern: '/api/admin/stream-check',
    access: 'admin',
    handle: ({ res, url }) => {
      const { silentMs, totalMs } = query.parse(
        Object.fromEntries(url.searchParams),
      )
      if (active) throw new ApiError(409, 'check_running')
      active = true
      const stop = new AbortController()
      const response: ServerResponse = res
      response.once('close', () => {
        active = false
        stop.abort()
      })
      streamTurn({
        events: scripted(silentMs, totalMs, stop.signal),
        response,
        keepAliveMs: options.keepAliveMs ?? KEEP_ALIVE_MS,
      })
    },
  }
}
