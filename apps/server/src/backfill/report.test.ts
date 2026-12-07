import { describe, expect, test } from 'vitest'
import { createTally, formatReport, type TallyItem } from './report.ts'

const item = (
  type: string,
  { source = 'poe-ninja', league = 'Runes of Aldur', id = 'x' } = {},
): TallyItem => ({
  source,
  league,
  type,
  dataset: `exchange-details:${league}:${type}:${id}`,
})

describe('createTally', () => {
  test('counts stored, already and failed per source, league and type', () => {
    const tally = createTally({})
    tally.record(item('Currency', { id: 'a' }), 'stored')
    tally.record(item('Currency', { id: 'b' }), 'already')
    tally.record(item('Currency', { id: 'c' }), 'already')
    tally.record(item('Currency', { id: 'd' }), 'failed', 'HTTP 404')
    expect(tally.summary().rows).toEqual([
      {
        source: 'poe-ninja',
        league: 'Runes of Aldur',
        type: 'Currency',
        stored: 1,
        already: 2,
        failed: 1,
        notAttempted: 0,
      },
    ])
  })

  test('rows tied on source and league are sorted by type', () => {
    const tally = createTally({})
    for (const type of ['Runes', 'Currency', 'Essences']) {
      tally.record(item(type), 'stored')
    }
    expect(tally.summary().rows.map(row => row.type)).toEqual([
      'Currency',
      'Essences',
      'Runes',
    ])
  })

  test('rows are sorted by source, then league, then type', () => {
    const tally = createTally({})
    const leagues = [
      'Runes of Aldur',
      'HC Runes of Aldur',
      'Forbidden Rites',
      'HC Forbidden Rites',
    ]
    for (const source of ['poe2scout', 'poe-ninja']) {
      for (const league of leagues) {
        tally.record(item('b', { source, league }), 'stored')
        tally.record(item('a', { source, league }), 'stored')
      }
    }
    const keys = tally
      .summary()
      .rows.map(row => `${row.source}|${row.league}|${row.type}`)
    expect(keys).toEqual([...keys].sort())
    expect(keys[0]).toBe('poe-ninja|Forbidden Rites|a')
    expect(keys).toHaveLength(16)
  })

  test('lists every failure with source, dataset and reason, in order', () => {
    const tally = createTally({})
    tally.record(item('Runes', { id: 'z' }), 'failed', 'HTTP 404')
    tally.record(item('Currency', { id: 'a' }), 'failed', 'not JSON')
    expect(tally.summary().failures).toEqual([
      {
        source: 'poe-ninja',
        dataset: 'exchange-details:Runes of Aldur:Runes:z',
        reason: 'HTTP 404',
      },
      {
        source: 'poe-ninja',
        dataset: 'exchange-details:Runes of Aldur:Currency:a',
        reason: 'not JSON',
      },
    ])
  })

  test('no failure exits 0, one failure exits 1', () => {
    const clean = createTally({})
    clean.record(item('Currency'), 'stored')
    expect(clean.summary().exitCode).toBe(0)
    const failed = createTally({})
    failed.record(item('Currency'), 'stored')
    failed.record(item('Currency'), 'failed', 'HTTP 500')
    expect(failed.summary().exitCode).toBe(1)
  })

  test('a run where everything was already stored exits 0', () => {
    const tally = createTally({})
    tally.record(item('Currency', { id: 'a' }), 'already')
    tally.record(item('Currency', { id: 'b' }), 'already')
    const summary = tally.summary()
    expect(summary.rows[0]?.already).toBe(2)
    expect(summary.exitCode).toBe(0)
  })

  test('a warning is listed and does not change the exit code', () => {
    const tally = createTally({})
    tally.record(item('Currency'), 'stored')
    tally.warn('2 items without detailsId')
    const summary = tally.summary()
    expect(summary.warnings).toEqual(['2 items without detailsId'])
    expect(summary.exitCode).toBe(0)
    expect(formatReport(summary)).toContain('2 items without detailsId')
  })

  test('a reason holding the database password is scrubbed', () => {
    const password = 'pw-7f3k2q9x'
    const url = `postgres://poe2:${password}@localhost:5432/poe2_dev`
    const tally = createTally({ DATABASE_URL: url })
    tally.record(item('Currency'), 'failed', `connect failed: ${url}`)
    tally.stop('poe-ninja', `store failed: ${password}`)
    tally.warn(`odd ${password}`)
    const text = formatReport(tally.summary())
    expect(text).toContain('connect failed')
    expect(text).not.toContain(password)
  })

  test('a password with a broken escape does not break the tally', () => {
    const tally = createTally({
      DATABASE_URL: 'postgres://poe2:pw%zz@localhost:5432/poe2_dev',
    })
    tally.record(item('Currency'), 'failed', 'auth failed for pw%zz')
    expect(formatReport(tally.summary())).not.toContain('pw%zz')
  })

  test('control characters from a response never reach the report', () => {
    const tally = createTally({})
    const evil = 'cat\u001b[2J\u0007‮gory\r\n'
    tally.record(
      { source: 'poe2scout', league: `L${evil}`, type: evil, dataset: evil },
      'failed',
      `bad ${evil}`,
    )
    tally.warn(`warn ${evil}`)
    tally.stop('poe2scout', `stop ${evil}`)
    const text = formatReport(tally.summary())
    expect(text.replaceAll('\n', '')).not.toMatch(/[\p{Cc}\p{Cf}]/u)
    expect(text).toContain('cat?[2J??gory??')
  })

  test('long response text is cut', () => {
    const tally = createTally({})
    const long = 'x'.repeat(5000)
    tally.record(
      { source: 'poe2scout', league: long, type: long, dataset: long },
      'failed',
      long,
    )
    tally.stop('poe2scout', long)
    tally.warn(long)
    const { rows, failures, stops, warnings } = tally.summary()
    expect(rows[0]?.league.length).toBeLessThanOrEqual(80)
    expect(rows[0]?.type.length).toBeLessThanOrEqual(80)
    expect(rows[0]?.type.endsWith('…')).toBe(true)
    expect(failures[0]?.dataset.length).toBeLessThanOrEqual(300)
    expect(failures[0]?.reason.length).toBeLessThanOrEqual(300)
    expect(stops[0]?.reason.length).toBeLessThanOrEqual(300)
    expect(warnings[0]?.length).toBeLessThanOrEqual(300)
  })

  test('a stopped source counts its rest as not attempted and exits 1', () => {
    const tally = createTally({})
    for (const id of ['a', 'b', 'c']) {
      tally.record(item('Currency', { id }), 'not attempted')
    }
    tally.stop('poe-ninja', 'HTTP 403')
    const summary = tally.summary()
    expect(summary.rows[0]).toMatchObject({ notAttempted: 3, failed: 0 })
    expect(summary.failures).toEqual([])
    expect(summary.stops).toEqual([{ source: 'poe-ninja', reason: 'HTTP 403' }])
    expect(summary.exitCode).toBe(1)
    expect(formatReport(summary).match(/HTTP 403/g)).toHaveLength(1)
  })

  test('a not attempted row alone exits 1', () => {
    const tally = createTally({})
    tally.record(item('Currency'), 'not attempted')
    expect(tally.summary().exitCode).toBe(1)
  })

  test('a store-failure stop with no other failure exits 1', () => {
    const tally = createTally({})
    tally.record(item('Currency'), 'stored')
    tally.stop('poe-ninja', 'store failed: connection refused')
    expect(tally.summary().exitCode).toBe(1)
  })
})

describe('formatReport', () => {
  test('prints the table, stops, failures and warnings', () => {
    const tally = createTally({})
    tally.record(item('Currency', { id: 'a' }), 'stored')
    tally.record(item('Currency', { id: 'b' }), 'failed', 'HTTP 404')
    tally.stop('poe2scout', 'HTTP 403')
    tally.warn('1 item without detailsId')
    expect(formatReport(tally.summary())).toBe(
      [
        'source     league          type      stored  already  failed  not attempted',
        'poe-ninja  Runes of Aldur  Currency       1        0       1              0',
        '',
        'Stopped (1):',
        '  poe2scout: HTTP 403',
        '',
        'Failed (1):',
        '  poe-ninja exchange-details:Runes of Aldur:Currency:b: HTTP 404',
        '',
        'Warnings (1):',
        '  1 item without detailsId',
      ].join('\n'),
    )
  })
})
