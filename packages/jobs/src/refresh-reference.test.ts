import { GameVersionLabelError, parseGameVersion } from '@poe2/core'
import { ReferenceDataError } from '@poe2/db'
import { SourceResponseError, SourceSchemaError } from '@poe2/sources'
import { describe, expect, test, vi } from 'vitest'
import { FinalJobError, type JobContext } from './define.ts'
import { jobs } from './index.ts'
import {
  failureFor,
  refreshReference,
  type DatasetFailure,
} from './refresh-reference.ts'
import { refreshTree } from './refresh-tree.ts'
import { testJobContext } from './test-context.ts'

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

describe('refresh-reference sending the tree job', () => {
  function context(send: JobContext['send']) {
    const stop = () => Promise.reject(new Error('the import starts here'))
    return testJobContext({
      send,
      sources: {
        fetch: stop,
        fetchRaw: stop,
        parse: () => {
          throw new Error('the import starts here')
        },
      },
    })
  }

  async function started(ctx: ReturnType<typeof testJobContext>) {
    const error = await Promise.resolve(refreshReference.handler({}, ctx)).then(
      () => undefined,
      (thrown: unknown) => thrown,
    )
    const stored = await ctx.closeRun()
    return {
      error,
      messages: stored.events.map(event => `${event.level} ${event.message}`),
    }
  }

  test('sends refresh-tree before reading the RePoE index', async () => {
    const send = vi.fn<JobContext['send']>(() => Promise.resolve('id-1'))
    const { messages } = await started(context(send))
    expect(send).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledWith(
      refreshTree,
      {},
      {
        run: { trigger: 'cron', by: 'refresh-reference' },
        singletonKey: 'refresh-tree',
        singletonSeconds: 3600,
      },
    )
    expect(messages).toContain('info refresh-tree sent')
  })

  test('a dropped send is logged as already queued', async () => {
    const { messages } = await started(context(() => Promise.resolve(null)))
    expect(messages).toContain('info refresh-tree already queued')
  })

  test('a send that rejects is a warning and the import goes on', async () => {
    const { error, messages } = await started(
      context(() => Promise.reject(new Error('this process has no job queue'))),
    )
    expect(messages).toContain(
      'warn refresh-tree not sent: this process has no job queue',
    )
    expect(String(error)).not.toContain('no job queue')
  })
})
