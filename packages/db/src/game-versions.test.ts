import { createLogger } from '@poe2/core'
import { describe, expect, test } from 'vitest'
import type { Db } from './client.ts'
import {
  ensureGameVersion,
  placeReleaseDate,
  setGameVersion,
  type VersionDate,
} from './game-versions.ts'
import { ReferenceDataError } from './reference-error.ts'

const T = Date.parse('2026-05-26T00:00:00Z')
const ms = 1
const day = 86_400_000

function at(offset: number): Date {
  return new Date(T + offset)
}

function est(version: string, releasedAt: Date): VersionDate {
  return { version, releasedAt, estimated: true }
}

function conf(version: string, releasedAt: Date): VersionDate {
  return { version, releasedAt, estimated: false }
}

const dec11 = new Date('2026-12-11T00:00:00Z')
const dec12 = new Date('2026-12-12T00:00:00Z')

const untouchable = new Proxy<Db>({} as never, {
  get(_target, property) {
    throw new Error(`database touched: ${String(property)}`)
  },
})

describe('placeReleaseDate', () => {
  test.each([
    {
      name: 'V1 a first version keeps its date',
      others: [],
      request: est('0.5.5', at(0)),
      releasedAt: at(0),
      moved: false,
    },
    {
      name: 'V2 a date inside the gap stays',
      others: [est('0.4.0', at(-30 * day)), est('1.0.0', at(30 * day))],
      request: est('0.5.5', at(0)),
      releasedAt: at(0),
      moved: false,
    },
    {
      name: 'V3 an estimate after a confirmed higher version moves just before it',
      others: [conf('1.0.0', dec11)],
      request: est('0.5.5', dec12),
      releasedAt: new Date(dec11.getTime() - ms),
      moved: true,
    },
    {
      name: 'V4 an estimate on a lower version’s instant moves 1 ms after it',
      others: [est('0.4.0', at(0))],
      request: est('0.5.2', at(0)),
      releasedAt: at(ms),
      moved: true,
    },
    {
      name: 'V5 an estimate on a higher version’s instant moves 1 ms before it',
      others: [est('0.5.2', at(0))],
      request: est('0.4.0', at(0)),
      releasedAt: at(-ms),
      moved: true,
    },
    {
      name: 'V10 an estimate equal to the upper bound moves 1 ms before it',
      others: [est('0.4.0', at(0)), est('1.0.0', at(10 * day))],
      request: est('0.5.0', at(10 * day)),
      releasedAt: at(10 * day - ms),
      moved: true,
    },
    {
      name: 'V11 the own row is left out by the caller, so the date stays',
      others: [],
      request: est('0.4.0', at(5 * day)),
      releasedAt: at(5 * day),
      moved: false,
    },
    {
      name: 'V16 an estimate never moves a neighbour',
      others: [est('0.5.0', at(day))],
      request: est('0.4.0', at(2 * day)),
      releasedAt: at(day - ms),
      moved: true,
    },
  ])('$name', ({ others, request, releasedAt, moved }) => {
    const placement = placeReleaseDate(request, others)
    expect(placement.releasedAt).toEqual(releasedAt)
    expect(placement.neighbours).toEqual([])
    if (moved) {
      expect(placement.movedFrom).toEqual(request.releasedAt)
    } else {
      expect(placement.movedFrom).toBeUndefined()
      expect(placement.movedBy).toBeUndefined()
    }
  })

  test('V3 names the neighbour that moved the date', () => {
    const placement = placeReleaseDate(est('0.5.5', dec12), [
      conf('1.0.0', dec11),
    ])
    expect(placement.movedBy?.version).toBe('1.0.0')
  })

  test.each([
    {
      name: 'V8 a confirmed date moves an estimated higher version just after it',
      others: [est('0.5.5', new Date('2026-09-01T00:00:00Z'))],
      request: conf('0.5.0', new Date('2026-10-01T00:00:00Z')),
      neighbours: [
        {
          version: '0.5.5',
          from: new Date('2026-09-01T00:00:00Z'),
          to: new Date('2026-10-01T00:00:00.001Z'),
        },
      ],
    },
    {
      name: 'V12 the 1.0.0 patch note moves an estimated 0.5.5 dated after it',
      others: [est('0.5.5', dec12)],
      request: conf('1.0.0', dec11),
      neighbours: [
        {
          version: '0.5.5',
          from: dec12,
          to: new Date(dec11.getTime() - ms),
        },
      ],
    },
    {
      name: 'V13 three estimated higher versions move above it, highest written first',
      others: [
        est('0.5.0', at(day)),
        est('0.5.1', at(2 * day)),
        est('0.5.2', at(3 * day)),
      ],
      request: conf('0.4.0', at(5 * day)),
      neighbours: [
        { version: '0.5.2', from: at(3 * day), to: at(5 * day + 3 * ms) },
        { version: '0.5.1', from: at(2 * day), to: at(5 * day + 2 * ms) },
        { version: '0.5.0', from: at(day), to: at(5 * day + ms) },
      ],
    },
    {
      name: 'V15 the walk down goes on while rows are not below the bound, lowest written first',
      others: [est('0.3.0', at(-day)), est('0.4.0', at(0))],
      request: conf('0.5.0', at(-2 * day)),
      neighbours: [
        { version: '0.3.0', from: at(-day), to: at(-2 * day - 2 * ms) },
        { version: '0.4.0', from: at(0), to: at(-2 * day - ms) },
      ],
    },
  ])('$name', ({ others, request, neighbours }) => {
    const placement = placeReleaseDate(request, others)
    expect(placement.releasedAt).toEqual(request.releasedAt)
    expect(placement.movedFrom).toBeUndefined()
    expect(placement.neighbours).toEqual(neighbours)
  })

  test('a confirmed date inside its gap moves nothing', () => {
    const placement = placeReleaseDate(conf('0.5.0', at(0)), [
      est('0.4.0', at(-day)),
      conf('1.0.0', at(day)),
    ])
    expect(placement).toEqual({ releasedAt: at(0), neighbours: [] })
  })

  test.each([
    {
      name: 'V6 no free millisecond between two estimates',
      others: [est('0.4.0', at(0)), est('0.5.2', at(ms))],
      request: est('0.5.0', at(0)),
      names: ['0.5.0', '0.4.0 (estimated', '0.5.2 (estimated'],
    },
    {
      name: 'V7 a confirmed date after a confirmed higher version',
      others: [conf('1.0.0', dec11)],
      request: conf('0.5.5', dec12),
      names: ['0.5.5', '1.0.0 (confirmed'],
    },
    {
      name: 'a confirmed date before a confirmed lower version',
      others: [conf('0.4.0', dec12)],
      request: conf('0.5.5', dec11),
      names: ['0.5.5', '0.4.0 (confirmed'],
    },
    {
      name: 'a confirmed date equal to a confirmed neighbour',
      others: [conf('0.4.0', dec11)],
      request: conf('0.5.5', dec11),
      names: ['0.5.5', '0.4.0 (confirmed'],
    },
    {
      name: 'V14 no room for an estimate below a confirmed version',
      others: [est('0.5.0', at(day)), conf('0.5.2', at(5 * day + ms))],
      request: conf('0.4.0', at(5 * day)),
      names: ['0.4.0', '0.5.2 (confirmed'],
    },
  ])('$name throws naming both versions', ({ others, request, names }) => {
    let error: unknown
    try {
      placeReleaseDate(request, others)
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(ReferenceDataError)
    const message = (error as Error).message
    for (const name of names) expect(message).toContain(name)
    expect(message).toContain('pnpm game-version:set')
  })

  test('V9 three versions created in turn on one instant get T, T+1ms, T+2ms', () => {
    const stored: VersionDate[] = []
    for (const version of ['0.4.0', '0.5.0', '0.5.2']) {
      const { releasedAt } = placeReleaseDate(est(version, at(0)), stored)
      stored.push(est(version, releasedAt))
    }
    expect(stored.map(row => row.releasedAt)).toEqual([
      at(0),
      at(ms),
      at(2 * ms),
    ])
  })
})

describe('checks before the database', () => {
  const log = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

  test('a confirm request from a letter label throws before touching the database', async () => {
    await expect(
      ensureGameVersion(untouchable, '0.5.5h', {
        releasedAt: dec11,
        estimated: false,
        log,
      }),
    ).rejects.toThrow(ReferenceDataError)
  })

  test.each(['0.5.5.10', '0.5.5 Hotfix 3', '0.5.3 Restart'])(
    'a confirm request from %j throws before touching the database',
    async label => {
      await expect(
        ensureGameVersion(untouchable, label, {
          releasedAt: dec11,
          estimated: false,
          log,
        }),
      ).rejects.toThrow(ReferenceDataError)
    },
  )

  test('setGameVersion refuses a letter label before touching the database', async () => {
    await expect(
      setGameVersion(untouchable, '0.5.5h', dec11, log),
    ).rejects.toThrow(/is a letter/)
  })
})
