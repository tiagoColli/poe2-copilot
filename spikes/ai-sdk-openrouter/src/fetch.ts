// eslint-disable-next-line no-restricted-imports -- the provider's fetch must use the same undici as SnapshotAgent; @poe2/core has no fetch
import { fetch as undiciFetch, type Dispatcher } from 'undici'

/** One HTTP call as the spike saw it. Request headers are never kept. */
export type CapturedCall = {
  url: string
  requestBody: string | undefined
  status?: number
  rawResponse?: string
  truncatedAfterBytes?: number
  /** Set when the stream ended in an error, such as an abort. */
  aborted?: boolean
  /** Resolves once the raw response has been read to the end. */
  done: Promise<void>
}

export type SpikeFetchOptions = {
  /** Where every call is appended. */
  calls: CapturedCall[]
  /** An npm-undici dispatcher (snapshot recording or playback, a mock). */
  dispatcher?: Dispatcher
  /** Ends the response stream after this many bytes, without `[DONE]`. */
  truncateAfterBytes?: number
  /**
   * Ends the response stream at the index it returns, given the text received
   * so far; undefined keeps reading.
   */
  truncateAt?: (received: string) => number | undefined
}

function cutWhere(
  body: ReadableStream<Uint8Array>,
  decide: (received: string) => number | undefined,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let received = ''
  let sent = 0
  let cut = false
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (cut) return
        received += decoder.decode(chunk, { stream: true })
        const at = decide(received)
        if (at === undefined) {
          controller.enqueue(chunk)
          sent = received.length
          return
        }
        cut = true
        controller.enqueue(encoder.encode(received.slice(sent, at)))
        controller.terminate()
      },
    }),
  )
}

function truncated(
  body: ReadableStream<Uint8Array>,
  limit: number,
): ReadableStream<Uint8Array> {
  let left = limit
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (left <= 0) return
        const part = chunk.subarray(0, left)
        left -= part.length
        controller.enqueue(part)
        if (left <= 0) controller.terminate()
      },
    }),
  )
}

async function readAll(
  body: ReadableStream<Uint8Array>,
): Promise<{ text: string; aborted: boolean }> {
  const decoder = new TextDecoder()
  let text = ''
  try {
    for await (const chunk of body)
      text += decoder.decode(chunk, { stream: true })
    return { text: text + decoder.decode(), aborted: false }
  } catch {
    return { text, aborted: true }
  }
}

/**
 * A `fetch` for the provider: sends through npm undici (so an undici
 * dispatcher can be used), keeps each request body and raw response, and can
 * cut the response short.
 */
export function createSpikeFetch({
  calls,
  dispatcher,
  truncateAfterBytes,
  truncateAt,
}: SpikeFetchOptions): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    const requestBody = typeof init?.body === 'string' ? init.body : undefined
    const response = await undiciFetch(url, {
      ...init,
      ...(dispatcher === undefined ? {} : { dispatcher }),
    } as Parameters<typeof undiciFetch>[1])
    const call: CapturedCall = {
      url,
      requestBody,
      status: response.status,
      done: Promise.resolve(),
    }
    calls.push(call)
    const responseInit = {
      status: response.status,
      statusText: response.statusText,
      headers: new Headers([...response.headers]),
    }
    if (response.body === null) return new Response(null, responseInit)
    let source = response.body as ReadableStream<Uint8Array>
    if (truncateAfterBytes !== undefined) {
      source = truncated(source, truncateAfterBytes)
      call.truncatedAfterBytes = truncateAfterBytes
    }
    if (truncateAt !== undefined) source = cutWhere(source, truncateAt)
    const [forSdk, forLog] = source.tee()
    call.done = readAll(forLog).then(({ text, aborted }) => {
      call.rawResponse = text
      if (aborted) call.aborted = true
    })
    return new Response(forSdk, responseInit)
  }
}

/** Waits for every raw response, then returns the calls without their promise. */
export async function settled(
  calls: readonly CapturedCall[],
): Promise<Omit<CapturedCall, 'done'>[]> {
  await Promise.all(calls.map(each => each.done))
  return calls.map(
    ({
      url,
      requestBody,
      status,
      rawResponse,
      truncatedAfterBytes,
      aborted,
    }) => ({
      url,
      requestBody,
      ...(status === undefined ? {} : { status }),
      ...(rawResponse === undefined ? {} : { rawResponse }),
      ...(truncatedAfterBytes === undefined ? {} : { truncatedAfterBytes }),
      ...(aborted === undefined ? {} : { aborted }),
    }),
  )
}
