import { GameVersionLabelError, parseGameVersion } from '@poe2/core'
import { ReferenceDataError } from '@poe2/db'
import { SourceResponseError, SourceSchemaError } from '@poe2/sources'
import { describe, expect, test } from 'vitest'
import { FinalJobError } from './define.ts'
import { jobs } from './index.ts'
import {
  failureFor,
  refreshReference,
  type DatasetFailure,
} from './refresh-reference.ts'

const fields = {
  source: 'repoe',
  endpoint: 'mods',
  url: 'https://repoe-fork.github.io/poe2/mods.min.json',
}
const drift = () =>
  new SourceSchemaError({
    ...fields,
    fetchedAt: new Date(0),
    cache: 'bypass',
    issues: [{ path: ['IncreasedLife13', 'required_level'], message: 'x' }],
  })
const serverError = () => new SourceResponseError({ ...fields, status: 500 })
const refused = () => new ReferenceDataError('refusing to import nothing')
const dbStep = () =>
  new ReferenceDataError('import into ref_mods failed at chunk 1 of 1', {
    cause: new Error('canceling statement due to statement timeout'),
  })
const labelError = (): GameVersionLabelError => {
  try {
    parseGameVersion('Server Maintenance')
  } catch (error) {
    if (error instanceof GameVersionLabelError) return error
  }
  throw new Error('expected a GameVersionLabelError')
}

describe('refresh-reference', () => {
  test('refresh-reference is in the job list, runs daily at 06:00 UTC and accepts {}', () => {
    expect(jobs.get('refresh-reference')).toBe(refreshReference)
    expect(refreshReference).toMatchObject({
      source: 'repoe',
      cron: '0 6 * * *',
    })
    expect(refreshReference.dataset).toBeUndefined()
    expect(refreshReference.data.parse({})).toEqual({})
  })
})

describe('the job’s failure', () => {
  test.each<[string, 'final' | 'retry', DatasetFailure[], string]>([
    [
      'a schema drift',
      'final',
      [{ dataset: 'mods', error: drift() }],
      'refresh-reference failed for mods',
    ],
    [
      'a drift and a server error',
      'retry',
      [
        { dataset: 'mods', error: drift() },
        { dataset: 'uniques', error: serverError() },
      ],
      'refresh-reference failed for mods, uniques',
    ],
    [
      'input refused before the database',
      'final',
      [{ dataset: 'mods', error: refused() }],
      'refresh-reference failed for mods',
    ],
    [
      'a database step that failed',
      'retry',
      [{ dataset: 'mods', error: dbStep() }],
      'refresh-reference failed for mods',
    ],
    [
      'an index page without a label',
      'final',
      [
        {
          dataset: 'index',
          error: new ReferenceDataError('repoe index: no version label'),
        },
      ],
      'refresh-reference failed for index',
    ],
    [
      'a label no rule reads',
      'final',
      [{ dataset: 'index', error: labelError() }],
      'refresh-reference failed for index',
    ],
    [
      'two drifts, named in run order',
      'final',
      [
        { dataset: 'mods', error: drift() },
        { dataset: 'stats_by_file', error: drift() },
      ],
      'refresh-reference failed for mods, stats_by_file',
    ],
    [
      'a network error',
      'retry',
      [{ dataset: 'mods', error: new Error('socket hang up') }],
      'refresh-reference failed for mods',
    ],
  ])('%s gives a %s error', (_name, kind, failures, message) => {
    const error = failureFor(failures)
    expect(error.message).toBe(message)
    expect(error instanceof FinalJobError).toBe(kind === 'final')
    expect(error.cause).toBe(failures[0]?.error)
  })
})
