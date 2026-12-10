import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import {
  approvedProposals,
  cleanProposals,
  decisionsSchema,
  MemoryPassError,
  parseModelJson,
  proposalsSchema,
  type Proposal,
} from './schemas.ts'

const refs = new Set(['m1', 'm2', 'm3'])

describe('the schemas are flat', () => {
  test('the JSON schemas handed to a provider have no oneOf and no maxItems', () => {
    for (const schema of [proposalsSchema, decisionsSchema]) {
      const json = JSON.stringify(z.toJSONSchema(schema))
      expect(json).not.toContain('oneOf')
      expect(json).not.toContain('maxItems')
    }
  })
})

describe('parseModelJson', () => {
  test('reads plain JSON, a fenced block and JSON inside other text', () => {
    expect(parseModelJson('{"a":1}')).toEqual({ a: 1 })
    expect(parseModelJson('```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(parseModelJson('Here you go: {"a":1} done')).toEqual({ a: 1 })
  })

  test('throws a typed failure for text that is not JSON', () => {
    expect(() => parseModelJson('nothing here')).toThrow(MemoryPassError)
  })
})

describe('cleanProposals', () => {
  const raw = (items: object[]) =>
    proposalsSchema.parse({ proposals: items }).proposals

  test('turns valid add, update and remove entries into proposals named p1..', () => {
    expect(
      cleanProposals(
        raw([
          { action: 'add', text: 'plays melee', league: 'Dawn' },
          { action: 'update', ref: 'm1', text: 'plays ranged' },
          { action: 'remove', ref: 'm2' },
        ]),
        { entryRefs: refs, max: 5 },
      ),
    ).toEqual([
      { ref: 'p1', action: 'add', text: 'plays melee', league: 'Dawn' },
      { ref: 'p2', action: 'update', target: 'm1', text: 'plays ranged' },
      { ref: 'p3', action: 'remove', target: 'm2' },
    ])
  })

  test('cuts to the cap in code, keeping the first ones', () => {
    const items = ['a', 'b', 'c'].map(text => ({ action: 'add', text }))
    expect(
      cleanProposals(raw(items), { entryRefs: refs, max: 2 }),
    ).toHaveLength(2)
  })

  test('drops an entry missing its per-action field, an unknown ref and bad text', () => {
    const kept = cleanProposals(
      raw([
        { action: 'update', ref: 'm1' },
        { action: 'update', text: 'x' },
        { action: 'update', ref: 'm9', text: 'x' },
        { action: 'remove' },
        { action: 'remove', ref: 'm9' },
        { action: 'add' },
        { action: 'add', text: 'see https://x.test' },
        { action: 'add', text: 'ok' },
      ]),
      { entryRefs: refs, max: 5 },
    )
    expect(kept).toEqual([{ ref: 'p1', action: 'add', text: 'ok' }])
  })

  test('normalises a text with a newline to one line and accepts null fields', () => {
    const kept = cleanProposals(
      raw([{ action: 'add', text: 'two\nlines', ref: null, league: null }]),
      { entryRefs: refs, max: 5 },
    )
    expect(kept).toEqual([{ ref: 'p1', action: 'add', text: 'two lines' }])
  })
})

describe('approvedProposals', () => {
  const proposals: Proposal[] = [
    { ref: 'p1', action: 'add', text: 'a' },
    { ref: 'p2', action: 'update', target: 'm1', text: 'b' },
    { ref: 'p3', action: 'remove', target: 'm2' },
  ]
  const decisions = (items: object[]) =>
    decisionsSchema.parse({ decisions: items }).decisions

  test('approves, edits and rejects; a proposal without a verdict is rejected', () => {
    const out = approvedProposals(
      proposals,
      decisions([
        { ref: 'p1', verdict: 'edit', text: 'a fixed' },
        { ref: 'p2', verdict: 'reject' },
      ]),
    )
    expect(out).toEqual([{ ref: 'p1', action: 'add', text: 'a fixed' }])
  })

  test('an unknown ref is ignored, and the first decision for a ref counts', () => {
    const out = approvedProposals(
      proposals,
      decisions([
        { ref: 'p9', verdict: 'approve' },
        { ref: 'p3', verdict: 'approve' },
        { ref: 'p3', verdict: 'reject' },
      ]),
    )
    expect(out).toEqual([{ ref: 'p3', action: 'remove', target: 'm2' }])
  })

  test('an edit that breaks the memory rules, or edits a removal, is rejected', () => {
    const out = approvedProposals(
      proposals,
      decisions([
        { ref: 'p1', verdict: 'edit', text: 'see https://x.test' },
        { ref: 'p2', verdict: 'edit' },
        { ref: 'p3', verdict: 'edit', text: 'whatever' },
      ]),
    )
    expect(out).toEqual([])
  })
})
