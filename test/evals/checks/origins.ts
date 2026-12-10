import { originSchema } from '@poe2/shapes'
import type { Registry } from '@poe2/tools'
import { z } from 'zod'
import type { ToolCallRecord } from '../transcript.ts'

export type Failure = { tool: string; reason: string }

/** Whether a tool's output schema declares `origins`; a schema that is not an object (a union, an array) declares none. */
function declaresOrigins(output: unknown): boolean {
  return output instanceof z.ZodObject && 'origins' in output.shape
}

/** A result with a list and every list empty: "no hits", the one case where `origins: []` is allowed. */
function hasNoHits(result: Record<string, unknown>): boolean {
  const lists = Object.entries(result).filter(
    ([key, value]) => key !== 'origins' && Array.isArray(value),
  )
  return (
    lists.length > 0 &&
    lists.every(([, list]) => (list as unknown[]).length === 0)
  )
}

/**
 * Every successful result of a tool that declares `origins` carries valid ones.
 * The declaration is read from the tool's own output schema, so a new tool is
 * covered with no edit here.
 */
export function originsPresent(
  toolCalls: readonly ToolCallRecord[],
  registry: Pick<Registry, 'get'>,
): { ok: boolean; failures: Failure[] } {
  const failures: Failure[] = []
  for (const call of toolCalls) {
    if (!call.ok) continue
    const tool = registry.get(call.name)
    if (tool === undefined || !declaresOrigins(tool.output)) continue
    const result = call.result
    if (
      typeof result !== 'object' ||
      result === null ||
      !('origins' in result)
    ) {
      failures.push({ tool: call.name, reason: 'the result has no origins' })
      continue
    }
    const record = result as Record<string, unknown>
    const parsed = z.array(originSchema).safeParse(record['origins'])
    if (!parsed.success) {
      failures.push({ tool: call.name, reason: 'an origin is not valid' })
    } else if (parsed.data.length === 0 && !hasNoHits(record)) {
      failures.push({
        tool: call.name,
        reason: 'origins is empty but the result has data',
      })
    }
  }
  return { ok: failures.length === 0, failures }
}
