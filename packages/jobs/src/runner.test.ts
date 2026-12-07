import { ConfigError, createLogger } from '@poe2/core'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { defineJob } from './define.ts'
import { createJobList } from './list.ts'
import { startJobRunner } from './runner.ts'
import { testJobRuntime } from './test-context.ts'

const unreachable = 'postgres://u:p@127.0.0.1:1/x_test'
const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

const list = createJobList([
  defineJob({
    name: 'ticking',
    description: 'has a cron',
    data: z.object({}),
    cron: '0 * * * *',
    handler: () => null,
  }),
  defineJob({
    name: 'plain',
    description: 'no cron',
    data: z.object({}),
    handler: () => null,
  }),
])

function start(disabledSchedules: string[], disabledJobs: string[] = []) {
  return startJobRunner({
    url: unreachable,
    jobs: list,
    disabledSchedules,
    disabledJobs,
    logger,
    runtime: testJobRuntime(),
  })
}

describe('startJobRunner', () => {
  test('rejects an unknown disabled schedule before connecting', async () => {
    const result = start(['nope'])
    await expect(result).rejects.toBeInstanceOf(ConfigError)
    await expect(result).rejects.toThrow(
      'JOBS_DISABLED_SCHEDULES: unknown job "nope"',
    )
  })

  test('rejects an unknown disabled job before connecting', async () => {
    const result = start([], ['nope'])
    await expect(result).rejects.toBeInstanceOf(ConfigError)
    await expect(result).rejects.toThrow('JOBS_DISABLED: unknown job "nope"')
  })

  test('rejects disabling a job that has no schedule', async () => {
    await expect(start(['plain'])).rejects.toThrow(
      'JOBS_DISABLED_SCHEDULES: job "plain" has no schedule',
    )
  })
})
