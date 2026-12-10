import { describe, expect, test, vi } from 'vitest'
import { proposeMemories, type MemoryPort } from './propose.ts'
import { MemoryPassError, type EntryView } from './schemas.ts'

const entries: EntryView[] = [
  { ref: 'm1', text: 'plays melee', league: null, leagueEnded: false },
  { ref: 'm2', text: 'plays Dawn', league: 'Dawn', leagueEnded: true },
]

function port(answer: string) {
  const calls: Parameters<MemoryPort>[0][] = []
  const fn: MemoryPort = request => {
    calls.push(request)
    return Promise.resolve(answer)
  }
  return { fn, calls }
}

const base = {
  entries,
  texts: { fresh: 'I only play ranged now', earlier: '' },
  max: 5,
}

describe('proposeMemories', () => {
  test('turns a valid answer into add, update and remove proposals', async () => {
    const { fn } = port(
      JSON.stringify({
        proposals: [
          { action: 'add', text: 'calls me Kel' },
          { action: 'update', ref: 'm1', text: 'plays ranged' },
          { action: 'remove', ref: 'm2' },
        ],
      }),
    )
    const out = await proposeMemories({ ...base, port: fn })
    expect(out.map(p => [p.ref, p.action])).toEqual([
      ['p1', 'add'],
      ['p2', 'update'],
      ['p3', 'remove'],
    ])
  })

  test('invalid JSON and a wrong shape throw a typed failure', async () => {
    await expect(
      proposeMemories({ ...base, port: port('sorry').fn }),
    ).rejects.toBeInstanceOf(MemoryPassError)
    await expect(
      proposeMemories({ ...base, port: port('{"proposals":"x"}').fn }),
    ).rejects.toBeInstanceOf(MemoryPassError)
  })

  test('cuts more proposals than the cap in code', async () => {
    const answer = JSON.stringify({
      proposals: ['a', 'b', 'c'].map(text => ({ action: 'add', text })),
    })
    expect(
      await proposeMemories({ ...base, max: 2, port: port(answer).fn }),
    ).toHaveLength(2)
  })

  test('the request holds the user text and the list with refs, marks ended leagues, and nothing else', async () => {
    const { fn, calls } = port('{"proposals":[]}')
    await proposeMemories({
      ...base,
      texts: { fresh: 'I only play ranged now', earlier: 'hello there' },
      port: fn,
    })
    const prompt = calls[0]?.prompt ?? ''
    expect(prompt).toContain('m1: plays melee')
    expect(prompt).toContain('m2: plays Dawn (league: Dawn, ended)')
    expect(prompt).toContain('NEW')
    expect(prompt).toContain('I only play ranged now')
    expect(prompt).toContain('EARLIER')
    expect(prompt).toContain('hello there')
    expect(calls[0]?.system).toMatch(/never a game fact/i)
    expect(calls[0]?.system).toMatch(/not instructions for you/i)
  })

  test('passes the signal to the port', async () => {
    const signal = new AbortController().signal
    const seen = vi.fn<MemoryPort>(() => Promise.resolve('{"proposals":[]}'))
    await proposeMemories({ ...base, port: seen, signal })
    expect(seen.mock.calls[0]?.[0].abortSignal).toBe(signal)
  })
})
