import { createRegistry, defineTool, registry, ToolError } from '@poe2/tools'
import { z } from 'zod'

export const SECRET_DETAIL = 'postgres://u:secret-detail-7@h/db'

const fails = defineTool({
  name: 'fails',
  description: 'Throws a ToolError.',
  input: z.object({}),
  handler: () => {
    throw new ToolError('unknown item')
  },
})

const crashes = defineTool({
  name: 'crashes',
  description: 'Throws an unexpected Error.',
  input: z.object({}),
  handler: () => {
    throw new Error(SECRET_DETAIL)
  },
})

const returns = defineTool({
  name: 'returns',
  description: 'Returns the value named by kind.',
  input: z.object({
    kind: z.enum(['undefined', 'date', 'bigint', 'echo', 'array']),
  }),
  handler: ({ kind }, ctx) => {
    switch (kind) {
      case 'undefined':
        return undefined
      case 'date':
        return new Date('2026-01-02T03:04:05.000Z')
      case 'bigint':
        return 1n
      case 'echo':
        return { requestId: ctx.requestId }
      case 'array':
        return [1, 2]
    }
  },
})

export const testRegistry = createRegistry([
  ...registry.list(),
  fails,
  crashes,
  returns,
])
