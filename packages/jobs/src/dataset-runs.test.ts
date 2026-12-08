import { GameVersionLabelError, parseGameVersion } from '@poe2/core'
import { ReferenceDataError } from '@poe2/db'
import { SourceResponseError, SourceSchemaError } from '@poe2/sources'
import { describe, expect, test } from 'vitest'
import { isFinalFailure } from './dataset-runs.ts'

const fields = {
  source: 'tree-export',
  endpoint: 'data',
  url: 'https://raw.githubusercontent.com/x/y/z/data.json',
}

function labelError(): GameVersionLabelError {
  try {
    parseGameVersion('Server Maintenance')
  } catch (error) {
    if (error instanceof GameVersionLabelError) return error
  }
  throw new Error('expected a GameVersionLabelError')
}

describe('isFinalFailure', () => {
  test.each<[string, boolean, () => unknown]>([
    [
      'a schema drift',
      true,
      () =>
        new SourceSchemaError({
          ...fields,
          fetchedAt: new Date(0),
          cache: 'bypass',
          issues: [{ path: ['nodes'], message: 'x' }],
        }),
    ],
    ['a label no rule reads', true, labelError],
    [
      'input refused before the database',
      true,
      () => new ReferenceDataError('refusing to import nothing'),
    ],
    [
      'a database step that failed',
      false,
      () =>
        new ReferenceDataError('import failed', {
          cause: new Error('statement timeout'),
        }),
    ],
    [
      'a server error',
      false,
      () => new SourceResponseError({ ...fields, status: 500 }),
    ],
    ['a network error', false, () => new Error('socket hang up')],
    ['something thrown that is not an error', false, () => 'boom'],
  ])('%s is %s', (_name, final, make) => {
    expect(isFinalFailure(make())).toBe(final)
  })
})
