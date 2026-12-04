import type { PgBoss } from 'pg-boss'
import { describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { defineJob } from './define.ts'
import { sendJob } from './send.ts'

function fakeBoss() {
  const send = vi.fn<
    (name: string, data: unknown, options?: unknown) => Promise<string>
  >(() => Promise.resolve('id-1'))
  return { boss: { send } as unknown as PgBoss, send }
}

const parsed = defineJob({
  name: 'parsed',
  description: 'transforms its data',
  data: z.object({
    n: z.string().transform(Number),
    tag: z.string().default('x'),
  }),
  handler: () => undefined,
})

describe('sendJob', () => {
  test('stores the data as given, so the worker parses it once', async () => {
    const { boss, send } = fakeBoss()
    await expect(sendJob(boss, parsed, { n: '5' })).resolves.toBe('id-1')
    expect(send).toHaveBeenCalledWith('parsed', { n: '5' }, undefined)
    expect(parsed.data.parse(send.mock.calls[0]?.[1])).toEqual({
      n: 5,
      tag: 'x',
    })
  })

  test('rejects invalid data without sending', async () => {
    const { boss, send } = fakeBoss()
    await expect(
      sendJob(boss, parsed, { n: 5 } as unknown as { n: string }),
    ).rejects.toBeInstanceOf(z.ZodError)
    expect(send).not.toHaveBeenCalled()
  })
})
