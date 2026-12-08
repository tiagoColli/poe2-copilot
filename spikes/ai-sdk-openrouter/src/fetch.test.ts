import { MockAgent } from 'undici'
import { afterEach, describe, expect, it } from 'vitest'
import { createSpikeFetch, type CapturedCall } from './fetch.ts'

const SSE = 'data: {"a":1}\n\ndata: {"b":2}\n\ndata: [DONE]\n\n'
const URL_ = 'https://openrouter.test/api/v1/chat/completions'

function mockServer(): MockAgent {
  const agent = new MockAgent()
  agent.disableNetConnect()
  agent
    .get('https://openrouter.test')
    .intercept({ path: '/api/v1/chat/completions', method: 'POST' })
    .reply(200, SSE, { headers: { 'content-type': 'text/event-stream' } })
  return agent
}

const agents: MockAgent[] = []
afterEach(async () => {
  await Promise.all(agents.splice(0).map(agent => agent.close()))
})

async function call(truncateAfterBytes?: number) {
  const agent = mockServer()
  agents.push(agent)
  const calls: CapturedCall[] = []
  const spikeFetch = createSpikeFetch({
    dispatcher: agent,
    calls,
    ...(truncateAfterBytes === undefined ? {} : { truncateAfterBytes }),
  })
  const response = await spikeFetch(URL_, {
    method: 'POST',
    headers: { authorization: 'Bearer secret-key', 'content-type': 'json' },
    body: '{"model":"m","messages":[]}',
  })
  const text = await response.text()
  await Promise.all(calls.map(each => each.done))
  return { text, calls }
}

describe('createSpikeFetch', () => {
  it('captures the request body', async () => {
    const { calls } = await call()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.requestBody).toBe('{"model":"m","messages":[]}')
    expect(JSON.stringify(calls)).not.toContain('secret-key')
  })

  it('saves the raw response body and still hands the SDK an intact stream', async () => {
    const { text, calls } = await call()
    expect(text).toBe(SSE)
    expect(calls[0]?.rawResponse).toBe(SSE)
    expect(calls[0]?.status).toBe(200)
  })

  it('truncates the response after N bytes', async () => {
    const { text, calls } = await call(20)
    expect(text).toBe(SSE.slice(0, 20))
    expect(text).not.toContain('[DONE]')
    expect(calls[0]?.rawResponse).toBe(SSE.slice(0, 20))
    expect(calls[0]?.truncatedAfterBytes).toBe(20)
  })

  it('cuts the response where truncateAt says, on the text received so far', async () => {
    const agent = mockServer()
    agents.push(agent)
    const calls: CapturedCall[] = []
    const response = await createSpikeFetch({
      dispatcher: agent,
      calls,
      truncateAt: received => {
        const at = received.indexOf('"b"')
        return at === -1 ? undefined : at
      },
    })(URL_, { method: 'POST', body: '{}' })
    const text = await response.text()
    await calls[0]?.done
    expect(text).toBe(SSE.slice(0, SSE.indexOf('"b"')))
    expect(calls[0]?.rawResponse).toBe(text)
  })

  it('keeps the partial raw response when the reader aborts', async () => {
    const agent = mockServer()
    agents.push(agent)
    const calls: CapturedCall[] = []
    const controller = new AbortController()
    const response = await createSpikeFetch({ dispatcher: agent, calls })(
      URL_,
      { method: 'POST', body: '{}', signal: controller.signal },
    )
    const reader = response.body?.getReader()
    if (reader === undefined) throw new Error('no body')
    await reader.read()
    controller.abort()
    await reader.cancel().catch(() => undefined)
    await calls[0]?.done
    expect(calls[0]?.aborted).toBe(true)
    expect(SSE.startsWith(calls[0]?.rawResponse ?? 'x')).toBe(true)
  })

  it('routes through the given dispatcher', async () => {
    const { text } = await call()
    expect(text).toContain('[DONE]')
  })
})
