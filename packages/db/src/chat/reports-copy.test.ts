import { describe, expect, test } from 'vitest'
import type { messages, toolCalls } from '../schema/index.ts'
import {
  buildReportCopy,
  parseReportCopy,
  reportCopySchema,
  type BuildCopyInput,
} from './reports.ts'
import type { StoredMessage } from './read-path.ts'

const toolTurn = [
  { type: 'step-start' },
  {
    type: 'tool-fails_safely',
    toolCallId: 'call_1',
    state: 'output-available',
    input: { query: 'x' },
    output: { ok: false, error: { code: 'upstream', message: 'down' } },
  },
  { type: 'text', text: 'It failed.', state: 'done' },
]

const at = new Date('2026-12-09T10:00:00Z')

function message(
  id: string,
  role: 'user' | 'assistant',
  parts: unknown[],
  extra: Partial<typeof messages.$inferSelect> = {},
): typeof messages.$inferSelect {
  return {
    id,
    userId: 'u1',
    conversationId: 'c1',
    parentId: null,
    role,
    parts,
    status: 'complete',
    model: role === 'assistant' ? 'x/model' : null,
    clientId: null,
    createdAt: at,
    updatedAt: at,
    ...extra,
  }
}

const stored = (row: typeof messages.$inferSelect) =>
  row as unknown as StoredMessage

function call(
  toolCallId: string,
  extra: Partial<typeof toolCalls.$inferSelect> = {},
): typeof toolCalls.$inferSelect {
  return {
    id: `row-${toolCallId}`,
    userId: 'u1',
    conversationId: 'c1',
    messageId: 'a1',
    toolCallId,
    name: 'price_check',
    arguments: { item: 'x' },
    result: { ok: true },
    status: 'ok',
    durationMs: 12,
    origins: [],
    createdAt: at,
    updatedAt: at,
    ...extra,
  }
}

const user = message('m1', 'user', [{ type: 'text', text: 'hello' }])
const answer = message('a1', 'assistant', toolTurn)

function input(overrides: Partial<BuildCopyInput> = {}): BuildCopyInput {
  return {
    answer,
    path: [stored(user), stored(answer)],
    pathProblems: [],
    sessionBlock: null,
    loadedSkills: [],
    toolCalls: [],
    ...overrides,
  }
}

describe('buildReportCopy', () => {
  test('the copy holds the answer, the path up to it, the session block, the loaded skills and the tool data', async () => {
    const copy = await buildReportCopy(
      input({
        sessionBlock: 'League: Dawn, day 3',
        loadedSkills: ['trade'],
        toolCalls: [
          call('c1', {
            origins: [{ source: 'poe.ninja' }] as never,
          }),
        ],
      }),
    )
    expect(reportCopySchema.safeParse(copy).success).toBe(true)
    expect(copy.answer).toMatchObject({
      id: 'a1',
      status: 'complete',
      partsValid: true,
      model: 'x/model',
    })
    expect(copy.answer.parts).toHaveLength(3)
    expect(copy.path.map(m => m.id)).toEqual(['m1'])
    expect(copy.sessionBlock).toBe('League: Dawn, day 3')
    expect(copy.loadedSkills).toEqual(['trade'])
    expect(copy.toolCalls[0]).toMatchObject({
      toolCallId: 'c1',
      name: 'price_check',
      origins: [{ source: 'poe.ninja' }],
    })
  })

  test('the first answer of a conversation has the one user message as its path', async () => {
    const copy = await buildReportCopy(input())
    expect(copy.path).toHaveLength(1)
    expect(copy.path[0]?.role).toBe('user')
  })

  test('no tool calls and no skills give empty lists, and no block gives null', async () => {
    const copy = await buildReportCopy(input())
    expect(copy.toolCalls).toEqual([])
    expect(copy.loadedSkills).toEqual([])
    expect(copy.sessionBlock).toBeNull()
  })

  test('keeps the stored order of three tool calls with equal times', async () => {
    const copy = await buildReportCopy(
      input({ toolCalls: [call('c1'), call('c2'), call('c3')] }),
    )
    expect(copy.toolCalls.map(c => c.toolCallId)).toEqual(['c1', 'c2', 'c3'])
  })

  test('an error or interrupted answer is copied with its status', async () => {
    const hurt = message('a1', 'assistant', [{ type: 'text', text: 'half' }], {
      status: 'interrupted',
    })
    const copy = await buildReportCopy(
      input({ answer: hurt, path: [stored(user), stored(hurt)] }),
    )
    expect(copy.answer.status).toBe('interrupted')
  })

  test('lists a path message that failed validation instead of dropping it silently', async () => {
    const copy = await buildReportCopy(input({ pathProblems: ['m0'] }))
    expect(copy.pathProblems).toEqual(['m0'])
  })

  test('an answer whose parts fail validation is stored raw and marked', async () => {
    const broken = message('a1', 'assistant', [{ type: 'mystery' }])
    const copy = await buildReportCopy(
      input({
        answer: broken,
        path: [stored(user)],
        pathProblems: ['a1'],
      }),
    )
    expect(copy.answer.partsValid).toBe(false)
    expect(copy.answer.parts).toEqual([{ type: 'mystery' }])
    expect(copy.pathProblems).toEqual([])
  })

  test('the path starts at the root of the answer branch, not at the sibling', async () => {
    const second = message('m2', 'user', [{ type: 'text', text: 'more' }])
    const copy = await buildReportCopy(
      input({ path: [stored(user), stored(second), stored(answer)] }),
    )
    expect(copy.path.map(m => m.id)).toEqual(['m1', 'm2'])
  })
})

describe('parseReportCopy', () => {
  test('reads a copy it built', async () => {
    const result = parseReportCopy(await buildReportCopy(input()))
    expect(result.success).toBe(true)
  })

  test('a copy of another version or missing its answer is a typed result, not a zod error', async () => {
    const copy = await buildReportCopy(input())
    const other = parseReportCopy({ ...copy, version: 2 })
    expect(other).toEqual({
      success: false,
      reason: expect.stringContaining('version 2') as unknown,
    })
    expect(parseReportCopy({ ...copy, answer: undefined }).success).toBe(false)
    expect(parseReportCopy(null).success).toBe(false)
  })
})
