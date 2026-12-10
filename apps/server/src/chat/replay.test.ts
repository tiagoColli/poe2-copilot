import { join } from 'node:path'
import { createLogger, loadConfig } from '@poe2/core'
import { readSnapshotEntries } from '@poe2/core/http-snapshots'
import { createRegistry, defineTool } from '@poe2/tools'
import { testToolContext } from '@poe2/tools/testing'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import type { ToolRuntime } from '../run-tool.ts'
import { chatLimits } from './limits.ts'
import { runTurn } from './run-turn.ts'
import { replayStream } from './test-model.ts'

const dir = join(import.meta.dirname, 'fixtures', 'openrouter')
const noRuntime: ToolRuntime = {
  sources: testToolContext().sources,
  db: undefined,
  jobs: undefined,
}
const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
const limits = chatLimits(loadConfig({ HTTP_CONTACT: 'dev@example.com' }))

const dummy = defineTool({
  name: 'dummy_lookup_03',
  description: 'Looks a value up.',
  input: z.object({ query: z.string() }),
  output: z.unknown(),
  handler: ({ query }) => ({ name: 'dummy_lookup_03', query, value: 30 }),
})

async function replay(names: string[], text: string) {
  delete process.env['OPENROUTER_API_KEY']
  const entries = await readSnapshotEntries(
    names.map(name => join(dir, `${name}.json`)),
  )
  const { stream, calls } = replayStream(entries)
  const turn = runTurn({
    stream,
    instructions: 'You are a short, plain assistant for Path of Exile 2.',
    history: [{ role: 'user', content: text }],
    originalMessages: [],
    toolbox: {
      registry: createRegistry([dummy]),
      runtime: noRuntime,
      user: { id: 'u1', role: 'member' },
    },
    limits,
    logger,
  })
  const result = await turn.done
  const ids = entries.flatMap(({ snapshot }) =>
    [
      ...Buffer.from(snapshot.responses[0]?.body ?? '', 'base64')
        .toString()
        .matchAll(/"id":"(gen-[^"]+)"/g),
    ].map(match => match[1]),
  )
  return { result, calls: calls(), ids: [...new Set(ids)] }
}

describe('the recorded streams through the loop', () => {
  test('replays the recorded text answer through the loop with no key', async () => {
    const { result, calls, ids } = await replay(
      ['text-answer'],
      'In one sentence, what is a waystone?',
    )
    expect(calls).toBe(1)
    expect(result.status).toBe('complete')
    expect(result.finishReason).toBe('stop')
    expect(result.parts.some(part => part.type === 'text')).toBe(true)
    expect(result.modelCalls.map(call => call.generationId)).toEqual(ids)
  })

  test('replays the recorded tool turn through the loop: one tool call, then the answer', async () => {
    const { result, calls, ids } = await replay(
      ['tool-call-step1', 'tool-call-step2'],
      'Call dummy_lookup_03 with query "x" and tell me the value.',
    )
    expect(calls).toBe(2)
    expect(result.status).toBe('complete')
    expect(result.finishReason).toBe('stop')
    const answer = result.parts
      .map(part => (part.type === 'text' ? part.text : ''))
      .join('')
    expect(answer).toContain('30')
    expect(
      result.parts.some(
        part =>
          part.type === 'tool-dummy_lookup_03' &&
          part.state === 'output-available',
      ),
    ).toBe(true)
    expect(result.modelCalls.map(call => call.generationId)).toEqual(ids)
  })
})
