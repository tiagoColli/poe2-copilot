import { describe, expect, it } from 'vitest'
import { sseChunks, toolArguments } from './sse.ts'

const chunk = (value: object) => `data: ${JSON.stringify(value)}\n\n`
const delta = (calls: object[]) =>
  chunk({ id: 'gen-1', choices: [{ delta: { tool_calls: calls } }] })

describe('sse', () => {
  it('skips comment lines and [DONE]', () => {
    const raw = `: OPENROUTER PROCESSING\n\n${chunk({ id: 'gen-1' })}data: [DONE]\n\n`
    expect(sseChunks(raw)).toEqual([{ id: 'gen-1' }])
  })

  it('assembles tool arguments across chunks by index, for three calls', () => {
    const raw =
      delta([
        { index: 0, id: 'a', function: { name: 'x', arguments: '{"q":' } },
      ]) +
      delta([
        { index: 1, id: 'b', function: { name: 'y', arguments: '{"r":1}' } },
      ]) +
      delta([{ index: 0, function: { arguments: '"v"}' } }]) +
      delta([{ index: 2, id: 'c', function: { name: 'z', arguments: '{}' } }])
    expect(toolArguments(raw)).toEqual([
      { index: 0, name: 'x', arguments: '{"q":"v"}' },
      { index: 1, name: 'y', arguments: '{"r":1}' },
      { index: 2, name: 'z', arguments: '{}' },
    ])
  })

  it('ignores a line that is not JSON', () => {
    expect(sseChunks('data: {broken\n\n')).toEqual([])
  })
})
