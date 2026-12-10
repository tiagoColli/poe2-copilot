import { describe, expect, test } from 'vitest'
import type { MemoryPort } from './propose.ts'
import { reviewProposals } from './review.ts'
import { MemoryPassError, type Proposal } from './schemas.ts'

const proposals: Proposal[] = [
  { ref: 'p1', action: 'add', text: 'a' },
  { ref: 'p2', action: 'add', text: 'b' },
  { ref: 'p3', action: 'add', text: 'c' },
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
  entries: [],
  texts: { fresh: 'I like a, b and c', earlier: '' },
  proposals,
}

describe('reviewProposals', () => {
  test('approves p1, edits p2 and rejects p3', async () => {
    const answer = JSON.stringify({
      decisions: [
        { ref: 'p1', verdict: 'approve' },
        { ref: 'p2', verdict: 'edit', text: 'b fixed' },
        { ref: 'p3', verdict: 'reject' },
      ],
    })
    expect(await reviewProposals({ ...base, port: port(answer).fn })).toEqual([
      proposals[0],
      { ref: 'p2', action: 'add', text: 'b fixed' },
    ])
  })

  test('a proposal without a verdict is rejected', async () => {
    const answer = JSON.stringify({
      decisions: [
        { ref: 'p1', verdict: 'approve' },
        { ref: 'p2', verdict: 'approve' },
      ],
    })
    const out = await reviewProposals({ ...base, port: port(answer).fn })
    expect(out.map(p => p.ref)).toEqual(['p1', 'p2'])
  })

  test('no proposals means no call', async () => {
    const { fn, calls } = port('{}')
    expect(await reviewProposals({ ...base, proposals: [], port: fn })).toEqual(
      [],
    )
    expect(calls).toHaveLength(0)
  })

  test('the request names the proposals and the rules', async () => {
    const { fn, calls } = port('{"decisions":[]}')
    await reviewProposals({ ...base, port: fn })
    expect(calls[0]?.prompt).toContain('p1: add "a"')
    expect(calls[0]?.system).toMatch(/strict/i)
  })

  test('an answer that is not JSON throws a typed failure', async () => {
    await expect(
      reviewProposals({ ...base, port: port('no').fn }),
    ).rejects.toBeInstanceOf(MemoryPassError)
  })
})
