import { describe, expect, test, vi } from 'vitest'
import { entryParams, recordList } from './fixtures.ts'
import { trade2 } from './trade2.ts'
import {
  firstHashes,
  pinRecordLeague,
  scrubTrade2Fetch,
  trade2RecordLeague,
} from './trade2-fixtures.ts'

describe('trade2 record helpers', () => {
  const league = (id: string, realm = 'poe2') => ({ id, realm, text: id })
  const today = [
    'Forbidden Rites',
    'HC Forbidden Rites',
    'Runes of Aldur',
    'HC Runes of Aldur',
    'Standard',
    'Hardcore',
  ].map(id => league(id))
  const body = (list: readonly { id: string }[]) =>
    Buffer.from(JSON.stringify({ result: list }))
  const idsOf = (buffer: Buffer) =>
    (
      JSON.parse(buffer.toString('utf8')) as { result: { id: string }[] }
    ).result.map(l => l.id)
  const entry = (endpoint: string) => {
    const found = recordList.find(
      e => e.adapter === trade2 && e.endpoint === endpoint,
    )
    if (found === undefined) throw new Error(`no trade2 ${endpoint} entry`)
    return found
  }

  test('RL1: the first temporary league wins', () => {
    expect(trade2RecordLeague(today)).toBe('Forbidden Rites')
  })

  test('RL2: permanent, HC and SSF leagues are skipped', () => {
    expect(
      trade2RecordLeague(
        ['Standard', 'Hardcore', 'SSF Standard', 'HC SSF Standard', 'Dawn'].map(
          id => league(id),
        ),
      ),
    ).toBe('Dawn')
  })

  test('RL3: with no temporary league Standard is picked, without it the rule throws', () => {
    expect(trade2RecordLeague([league('Hardcore'), league('Standard')])).toBe(
      'Standard',
    )
    expect(() =>
      trade2RecordLeague([league('Hardcore'), league('Standard', 'pc')]),
    ).toThrow('no trade2 league to record on')
  })

  test('RL4: another realm is skipped', () => {
    expect(trade2RecordLeague([league('Other', 'pc'), league('Dawn')])).toBe(
      'Dawn',
    )
  })

  test('RL5: the pin moves a league first, the rest keep their order', () => {
    const pinned = pinRecordLeague(body(today), 'Runes of Aldur')
    expect(idsOf(pinned)).toEqual([
      'Runes of Aldur',
      'Forbidden Rites',
      'HC Forbidden Rites',
      'HC Runes of Aldur',
      'Standard',
      'Hardcore',
    ])
    const leagues = (JSON.parse(pinned.toString('utf8')) as { result: never[] })
      .result
    expect(trade2RecordLeague(leagues)).toBe('Runes of Aldur')
  })

  test('RL6: a league not in the list throws', () => {
    expect(() => pinRecordLeague(body(today), 'Nope')).toThrow()
  })

  test.each([undefined, ''])(
    'RL7: pin %j leaves the body as it is',
    override => {
      const input = body(today)
      expect(pinRecordLeague(input, override).equals(input)).toBe(true)
    },
  )

  test('RL8: firstHashes', () => {
    expect(() => firstHashes([], 3)).toThrow('the search returned no results')
    expect(firstHashes(['a', 'b'], 3)).toEqual(['a', 'b'])
    expect(firstHashes(['a', 'b', 'c', 'd', 'e'], 3)).toEqual(['a', 'b', 'c'])
  })

  test('RL9: search chains after leagues, fetch after search, leagues has the pin trim', () => {
    expect(entry('search').after?.endpoint).toBe('leagues')
    expect(entry('fetch').after?.endpoint).toBe('search')
    expect(entry('leagues').trim).toBeTypeOf('function')
    expect(entry('fetch').scrub).toBe(scrubTrade2Fetch)
  })

  test.each(['Standard', 'HC Runes of Aldur', 'SSF Standard'])(
    'RL10: pinning %s throws, the rule would skip it',
    override => {
      const list = [...today, league('SSF Standard')]
      expect(() => pinRecordLeague(body(list), override)).toThrow()
    },
  )

  test('RL11: a pinned body still parses with the leagues schema', () => {
    const pinned = pinRecordLeague(body(today), 'Runes of Aldur')
    expect(
      trade2.endpoints.leagues.response.safeParse(
        JSON.parse(pinned.toString('utf8')),
      ).success,
    ).toBe(true)
  })

  test('RL12: the search params read no environment', () => {
    vi.stubEnv('TRADE2_RECORD_LEAGUE', 'Runes of Aldur')
    try {
      const params = entryParams(
        entry('search'),
        new Map([['leagues', { result: today }]]),
        new Date(),
      )
      expect(params).toMatchObject({
        ok: true,
        params: { league: 'Forbidden Rites' },
      })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  describe('scrubTrade2Fetch', () => {
    const result = (name: string) => ({
      id: 'h',
      listing: {
        method: 'psapi',
        indexed: '2026-12-08T00:01:50Z',
        whisper: '@x hi',
        whisper_token: 'tok',
        stash: { name: 'note', x: 0, y: 0 },
        account: { name, online: null, lastCharacterName: 'Char' },
      },
      item: { name: 'Ring' },
    })
    const scrub = (results: unknown[]) =>
      scrubTrade2Fetch(Buffer.from(JSON.stringify({ result: results })))

    test('SC1: the four fields go, the rest stays', () => {
      const out = JSON.parse(scrub([result('A#1')]).toString('utf8')) as {
        result: {
          listing: Record<string, unknown> & { account: object }
          item: object
        }[]
      }
      const [first] = out.result
      expect(first?.listing).not.toHaveProperty('whisper')
      expect(first?.listing).not.toHaveProperty('whisper_token')
      expect(first?.listing).not.toHaveProperty('stash')
      expect(first?.listing.account).not.toHaveProperty('lastCharacterName')
      expect(first?.listing.account).toEqual({
        name: 'Seller1#0001',
        online: null,
      })
      expect(first?.item).toEqual({ name: 'Ring' })
    })

    test('SC2: null results stay null', () => {
      const out = JSON.parse(scrub([null, result('A#1')]).toString('utf8')) as {
        result: unknown[]
      }
      expect(out.result[0]).toBeNull()
    })

    test('SC3: the scrubbed body still parses with the fetch schema', () => {
      const out: unknown = JSON.parse(
        scrub([null, result('A#1')]).toString('utf8'),
      )
      expect(trade2.endpoints.fetch.response.safeParse(out).success).toBe(true)
    })

    test('SC4: sellers are pseudonymised by first appearance, no real name is left', () => {
      const text = scrub([
        result('A#1'),
        result('B#2'),
        result('A#1'),
      ]).toString('utf8')
      const names = (
        JSON.parse(text) as {
          result: { listing: { account: { name: string } } }[]
        }
      ).result.map(r => r.listing.account.name)
      expect(names).toEqual(['Seller1#0001', 'Seller2#0002', 'Seller1#0001'])
      expect(text).not.toContain('A#1')
      expect(text).not.toContain('B#2')
    })
  })
})
