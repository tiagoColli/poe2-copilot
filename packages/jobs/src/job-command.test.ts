import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { defineJob } from './define.ts'
import {
  parseJobArgs,
  runJobCommand,
  startedBy,
  UsageError,
  usage,
} from './job-command.ts'
import { createJobList } from './list.ts'

const RUN_ID = '0190d7a2-1c3e-7000-8000-000000000001'

describe('parseJobArgs', () => {
  test.each([
    ['A1', [], 'expected a command'],
    ['A5', ['run', 'video', '--data', '{id:a}'], '--data is not JSON'],
    ['A6', ['run'], 'expected a job name'],
    ['A7', ['run', 'a', 'b'], 'expected one job name'],
    ['A9', ['status', 'nope'], 'not a run id: nope'],
    ['A10', ['frobnicate'], 'unknown command: frobnicate'],
    ['A11', ['list', '--data', '{}'], '--data is only for run'],
    ['unknown option', ['run', 'a', '--force'], /force/],
  ])('%s %j is a usage error', (_, argv, message) => {
    expect(() => parseJobArgs(argv)).toThrow(UsageError)
    expect(() => parseJobArgs(argv)).toThrow(message)
  })

  test('A2 list', () => {
    expect(parseJobArgs(['list'])).toEqual({ command: 'list' })
  })

  test('A3 run without data', () => {
    expect(parseJobArgs(['run', 'feed'])).toEqual({
      command: 'run',
      name: 'feed',
      data: undefined,
    })
  })

  test.each([
    [['run', 'video', '--data', '{"id":"a"}']],
    [['run', 'video', '--data={"id":"a"}']],
    [['run', '--data', '{"id":"a"}', 'video']],
  ])('A4 run with data %j', argv => {
    expect(parseJobArgs(argv)).toEqual({
      command: 'run',
      name: 'video',
      data: { id: 'a' },
    })
  })

  test('A8 status', () => {
    expect(parseJobArgs(['status', RUN_ID])).toEqual({
      command: 'status',
      runId: RUN_ID,
    })
  })
})

describe('runJobCommand without a database', () => {
  const jobs = createJobList([
    defineJob({
      name: 'video',
      description: 'summarize a video',
      data: z.object({ id: z.string() }),
      source: 'youtube',
      dataset: 'summary',
      chat: true,
      handler: () => null,
    }),
    defineJob({
      name: 'purge',
      description: 'purge events',
      data: z.object({}),
      cron: '30 3 * * *',
      runLog: false,
      handler: () => null,
    }),
  ])

  function run(argv: string[]) {
    const out: string[] = []
    const err: string[] = []
    const code = runJobCommand({
      argv,
      env: {},
      root: undefined,
      jobs,
      stdout: m => out.push(m),
      stderr: m => err.push(m),
    })
    return { code, out, err }
  }

  test('job list prints every job with schedule, source, dataset, chat, on-demand and params schema, without a database', async () => {
    const { code, out, err } = run(['list'])

    expect(await code).toBe(0)
    expect(err).toEqual([])
    const text = out.join('\n')
    expect(text).toContain('video: summarize a video')
    expect(text).toContain('  schedule: none')
    expect(text).toContain('  source: youtube  dataset: summary')
    expect(text).toContain('  chat: yes  on demand: yes')
    expect(text).toContain('purge: purge events')
    expect(text).toContain('  schedule: 30 3 * * *')
    expect(text).toContain('  source: -  dataset: -')
    expect(text).toContain('  chat: no  on demand: no')
    expect(text).toMatch(/params: \{.*"id":\{"type":"string"\}.*\}/)
  })

  test('a usage error prints the reason and the usage and exits 1', async () => {
    const { code, out, err } = run(['frobnicate'])

    expect(await code).toBe(1)
    expect(out).toEqual([])
    expect(err).toEqual([`unknown command: frobnicate\n${usage}`])
  })

  test('run without DATABASE_URL says so and exits 1', async () => {
    const { code, err } = run(['run', 'video', '--data', '{"id":"a"}'])

    expect(await code).toBe(1)
    expect(err).toEqual(['DATABASE_URL is required to run or read a job'])
  })
})

describe('startedBy', () => {
  test.each([
    [{ USER: 'tiago' }, 'tiago'],
    [{ USERNAME: 'tiago' }, 'tiago'],
    [{ USER: 'mac', USERNAME: 'win' }, 'mac'],
    [{ USER: '', USERNAME: 'win' }, 'win'],
    [{}, null],
  ])('A9 %j starts as %j (USERNAME is the Windows user)', (env, by) => {
    expect(startedBy(env)).toBe(by)
  })

  test('A10 the usage shows --data without POSIX quotes', () => {
    expect(usage).toContain('pnpm job run <name> [--data <json>]')
  })
})
