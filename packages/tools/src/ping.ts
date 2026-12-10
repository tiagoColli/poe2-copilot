import { z } from 'zod'
import { pingOutput } from '@poe2/shapes'
import { defineTool } from './define.ts'

export const ping = defineTool({
  name: 'ping',
  description:
    'Health check. Answers { pong: true, at } and echoes the optional message.',
  output: pingOutput,
  input: z.object({ message: z.string().max(1000).optional() }),
  handler: ({ message }) => ({
    pong: true as const,
    ...(message !== undefined && { message }),
    at: new Date().toISOString(),
  }),
})
