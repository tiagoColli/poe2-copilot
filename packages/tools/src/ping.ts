import { z } from 'zod'
import { defineTool } from './define.ts'

export const ping = defineTool({
  name: 'ping',
  description:
    'Health check. Answers { pong: true, at } and echoes the optional message.',
  input: z.object({ message: z.string().max(1000).optional() }),
  handler: ({ message }) => ({
    pong: true,
    ...(message !== undefined && { message }),
    at: new Date().toISOString(),
  }),
})
