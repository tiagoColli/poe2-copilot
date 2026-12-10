import { join } from 'node:path'
import { readSnapshotEntries } from '@poe2/core/http-snapshots'
import { describe, expect, test } from 'vitest'
import {
  scriptedModel,
  sequenceFetch,
  slowText,
  textStep,
  toolStep,
  testStream,
} from './test-model.ts'

const dir = join(import.meta.dirname, 'fixtures', 'openrouter')

describe('the scripted model', () => {
  test('plays a tool step then a text step', async () => {
    const model = scriptedModel([
      toolStep([{ name: 'lookup', input: { q: 'a' } }]),
      textStep('done'),
    ])
    const types = async () => {
      const { stream } = await model.doStream({ prompt: [] })
      const found: string[] = []
      for await (const part of stream) found.push(part.type)
      return found
    }
    expect(await types()).toContain('tool-call')
    expect(await types()).toContain('text-delta')
    await expect(model.doStream({ prompt: [] })).rejects.toThrow(/no step 3/)
  })

  test('a slow stream stops when its reader cancels', async () => {
    const slow = slowText({ chunks: 100, everyMs: 10 })
    const stream = testStream(scriptedModel([slow]))
    const controller = new AbortController()
    const result = stream({
      purpose: 'chat',
      messages: [{ role: 'user', content: 'hi' }],
      abortSignal: controller.signal,
    })
    const reader = result.stream.getReader()
    await reader.read()
    await new Promise(resolve => setTimeout(resolve, 30))
    controller.abort()
    await reader.cancel().catch(() => undefined)
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(slow.cancelled).toBe(true)
  })
})

describe('sequenceFetch', () => {
  const files = ['tool-call-step1', 'tool-call-step2'].map(name =>
    join(dir, `${name}.json`),
  )

  test('sequenceFetch answers the same request with the recorded responses in order', async () => {
    const { fetch, calls } = sequenceFetch(await readSnapshotEntries(files))
    const first = await (await fetch('https://x.test/a', {})).text()
    const second = await (await fetch('https://x.test/a', {})).text()
    expect(first).toContain('tool_calls')
    expect(second).toContain('30')
    expect(first).not.toBe(second)
    expect(calls()).toBe(2)
  })

  test('sequenceFetch refuses a call past the last response', async () => {
    const { fetch } = sequenceFetch(await readSnapshotEntries(files))
    await fetch('https://x.test/a', {})
    await fetch('https://x.test/a', {})
    await expect(fetch('https://x.test/a', {})).rejects.toThrow(
      /no recorded response for call 3/,
    )
  })
})
