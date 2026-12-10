import { describe, expect, test, vi } from 'vitest'
import { gatherSessionInputs, type SessionPorts } from './session-inputs.ts'

const NOW = new Date('2026-12-09T12:00:00Z')

function ports(over: Partial<SessionPorts> = {}): SessionPorts {
  return {
    now: () => NOW,
    currentLeague: () => Promise.resolve(undefined),
    memories: { listLoadable: () => Promise.resolve([]) },
    summaries: { latestExcept: () => Promise.resolve(undefined) },
    reviews: {
      untoldChanges: () => Promise.resolve({ reviewIds: [], changes: [] }),
      markTold: () => Promise.resolve(0),
    },
    ...over,
  }
}

describe('gatherSessionInputs', () => {
  test('no data gives empty inputs', async () => {
    const { inputs, reviewIds } = await gatherSessionInputs(ports(), 'c1')
    expect(inputs).toEqual({
      now: NOW,
      league: null,
      character: null,
      memories: [],
      noted: [],
      summary: null,
    })
    expect(reviewIds).toEqual([])
  })

  test('builds the block from the league, the memories and the last summary', async () => {
    const latestExcept = vi.fn(() =>
      Promise.resolve({
        summary: 'earlier talk',
        coveredUntil: '2026-12-08 10:00:00.123456+00',
      }),
    )
    const { inputs } = await gatherSessionInputs(
      ports({
        currentLeague: () =>
          Promise.resolve({
            name: 'Forbidden Rites',
            startsAt: new Date('2026-11-26T00:00:00Z'),
            startsAtEstimated: true,
            gameVersion: '0.5.5',
          }),
        memories: {
          listLoadable: () =>
            Promise.resolve([{ text: 'melee', league: null }]),
        },
        summaries: { latestExcept },
      }),
      'c1',
    )
    expect(latestExcept).toHaveBeenCalledWith('c1')
    expect(inputs.league).toEqual({
      name: 'Forbidden Rites',
      day: 14,
      startsAtEstimated: true,
      gameVersion: '0.5.5',
    })
    expect(inputs.memories).toEqual([{ text: 'melee', league: null }])
    expect(inputs.summary?.text).toBe('earlier talk')
    expect(inputs.summary?.on.toISOString()).toBe('2026-12-08T10:00:00.123Z')
  })

  test('asks for the memories a new chat may load at now', async () => {
    const listLoadable = vi.fn(() => Promise.resolve([]))
    await gatherSessionInputs(ports({ memories: { listLoadable } }), 'c1')
    expect(listLoadable).toHaveBeenCalledWith(NOW)
  })

  test('turns untold changes into noted lines and returns their reviews', async () => {
    const { inputs, reviewIds } = await gatherSessionInputs(
      ports({
        reviews: {
          untoldChanges: () =>
            Promise.resolve({
              reviewIds: ['r1'],
              changes: [{ action: 'add', text: 'solo' }],
            }),
          markTold: () => Promise.resolve(1),
        },
      }),
      'c1',
    )
    expect(inputs.noted).toEqual(['- added: "solo"'])
    expect(reviewIds).toEqual(['r1'])
  })

  test('a failing league lookup is not swallowed', async () => {
    await expect(
      gatherSessionInputs(
        ports({ currentLeague: () => Promise.reject(new Error('db down')) }),
        'c1',
      ),
    ).rejects.toThrow('db down')
  })

  test('a summary with an unreadable time throws', async () => {
    await expect(
      gatherSessionInputs(
        ports({
          summaries: {
            latestExcept: () =>
              Promise.resolve({ summary: 's', coveredUntil: 'garbage' }),
          },
        }),
        'c1',
      ),
    ).rejects.toThrow(RangeError)
  })
})
