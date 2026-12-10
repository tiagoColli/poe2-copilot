import { originsSchema } from '@poe2/shapes'
import { z } from 'zod'
import type { Tool } from './define.ts'

export type OriginExemption = { reason: string; pending?: string }

/** Tools whose results name no source, each with why. */
export const ORIGIN_EXEMPT: Readonly<Record<string, OriginExemption>> = {
  ping: { reason: 'a health check; it reads no source' },
  list_jobs: { reason: 'lists our own jobs; it reads no source' },
  run_job: { reason: 'starts our own job; it reads no source' },
  job_run_status: { reason: 'reports our own job run; it reads no source' },
  import_guide_links: {
    reason: 'writes what the user typed; it reads no source',
  },
  compare_items: {
    reason: 'computes from the two item texts it is given; it reads no source',
  },
  memory_save: {
    reason: "writes the user's own words; it reads no source",
  },
  load_skill: {
    reason: 'returns static skill text from the repo; it reads no source',
  },
}

const ORIGINS_JSON = JSON.stringify(z.toJSONSchema(originsSchema))

function hasOrigins(output: z.ZodType): boolean | undefined {
  if (!(output instanceof z.ZodObject)) return undefined
  return 'origins' in output.shape
}

/** What is wrong with the tools' declared origins, one sentence each. */
export function originGaps(
  tools: readonly Tool[],
  exempt: Readonly<Record<string, OriginExemption>>,
): string[] {
  const gaps: string[] = []
  const byName = new Map(tools.map(tool => [tool.name, tool]))
  for (const [name, { reason, pending }] of Object.entries(exempt)) {
    const tool = byName.get(name)
    if (reason.trim() === '') gaps.push(`${name}: exemption has no reason`)
    if (tool === undefined) {
      if (pending === undefined) gaps.push(`${name}: exempt but not registered`)
    } else if (hasOrigins(tool.output) === true) {
      gaps.push(`${name}: exempt but declares origins`)
    }
  }
  for (const tool of tools) {
    if (tool.name in exempt) continue
    const present = hasOrigins(tool.output)
    if (present === undefined) {
      gaps.push(`${tool.name}: output is not an object schema`)
    } else if (!present) {
      gaps.push(`${tool.name}: output has no origins`)
    } else if (
      JSON.stringify(
        z.toJSONSchema(
          (tool.output as z.ZodObject).shape['origins'] as z.ZodType,
        ),
      ) !== ORIGINS_JSON
    ) {
      gaps.push(`${tool.name}: origins is not a list of origins`)
    }
  }
  return gaps
}
