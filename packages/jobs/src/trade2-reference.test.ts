import { NoGameVersionError, ReferenceDataError } from '@poe2/db'
import { SourceResponseError, SourceSchemaError } from '@poe2/sources'
import { describe, expect, test } from 'vitest'
import { failureFor, type DatasetFailure } from './dataset-runs.ts'
import { FinalJobError } from './define.ts'
import { jobs } from './index.ts'
import { trade2Reference } from './trade2-reference.ts'

const fields = {
  source: 'trade2-data',
  endpoint: 'items',
  url: 'https://www.pathofexile.com/api/trade2/data/items',
}
const drift = () =>
  new SourceSchemaError({
    ...fields,
    fetchedAt: new Date(0),
    cache: 'bypass',
    issues: [{ path: ['result', 0, 'entries', 0, 'type'], message: 'x' }],
  })
const forbidden = () => new SourceResponseError({ ...fields, status: 403 })

describe('trade2-reference definition', () => {
  test('D1: it is in the job list with source trade2-data', () => {
    expect(jobs.get('trade2-reference')).toBe(trade2Reference)
    expect(trade2Reference.source).toBe('trade2-data')
  })

  test('D2: trade2-reference runs daily at 07:00', () => {
    expect(trade2Reference.cron).toBe('0 7 * * *')
  })

  test('D3: the data takes an optional game version of 1 to 50 characters', () => {
    const { data } = trade2Reference
    expect(data.safeParse({}).success).toBe(true)
    expect(data.safeParse({ gameVersion: '1.0.0' }).success).toBe(true)
    expect(data.safeParse({ gameVersion: '' }).success).toBe(false)
    expect(data.safeParse({ gameVersion: 5 }).success).toBe(false)
    expect(data.safeParse({ gameVersion: 'x'.repeat(51) }).success).toBe(false)
  })
})

describe('the job’s failure', () => {
  test.each<[string, 'final' | 'retry', DatasetFailure[], string]>([
    [
      'E1: no game version',
      'final',
      [{ dataset: 'game-version', error: new NoGameVersionError() }],
      'trade2-reference failed for game-version',
    ],
    [
      'E2: a schema drift',
      'final',
      [{ dataset: 'items', error: drift() }],
      'trade2-reference failed for items',
    ],
    [
      'E3: duplicate keys',
      'final',
      [
        {
          dataset: 'stats',
          error: new ReferenceDataError('duplicate keys in ref_trade_stats'),
        },
      ],
      'trade2-reference failed for stats',
    ],
    [
      'E4: a 403',
      'retry',
      [{ dataset: 'stats', error: forbidden() }],
      'trade2-reference failed for stats',
    ],
    [
      'E5: a database step that failed',
      'retry',
      [
        {
          dataset: 'static',
          error: new ReferenceDataError('import into ref_trade_static failed', {
            cause: new Error('statement timeout'),
          }),
        },
      ],
      'trade2-reference failed for static',
    ],
    [
      'E6: a drift and a 403',
      'retry',
      [
        { dataset: 'items', error: drift() },
        { dataset: 'static', error: forbidden() },
      ],
      'trade2-reference failed for items, static',
    ],
    [
      'E7: the message names every failed dataset in run order',
      'final',
      [
        { dataset: 'stats', error: drift() },
        { dataset: 'items', error: drift() },
      ],
      'trade2-reference failed for stats, items',
    ],
  ])('%s', (_name, kind, failures, message) => {
    const error = failureFor('trade2-reference', failures)
    expect(error.message).toBe(message)
    expect(error instanceof FinalJobError).toBe(kind === 'final')
    expect(error.cause).toBe(failures[0]?.error)
  })
})
