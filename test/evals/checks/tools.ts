import type { Transcript } from '../transcript.ts'

const LOAD_SKILL = 'load_skill'

/** Each group is satisfied when any one of its tools was called. */
export function expectedTools(
  transcript: Pick<Transcript, 'toolCalls'>,
  expected: readonly (readonly string[])[],
): { ok: boolean; missing: string[][] } {
  const called = new Set(transcript.toolCalls.map(call => call.name))
  const missing = expected
    .filter(group => !group.some(name => called.has(name)))
    .map(group => [...group])
  return { ok: missing.length === 0, missing }
}

/**
 * After a specialist is loaded, the tools called stay within the union of the
 * loaded specialists' `allowed-tools` (plus `load_skill`). Before one is
 * loaded nothing is checked. `Skill` and names the registry does not know are
 * ignored.
 */
export function toolsWithinSkills(
  transcript: Pick<Transcript, 'toolCalls' | 'loadedSkills'>,
  allowedBySkill: ReadonlyMap<string, readonly string[]>,
): { ok: boolean; outside: string[] } {
  if (transcript.loadedSkills.length === 0) return { ok: true, outside: [] }
  const allowed = new Set<string>([LOAD_SKILL])
  for (const skill of transcript.loadedSkills) {
    for (const tool of allowedBySkill.get(skill) ?? []) allowed.add(tool)
  }
  const outside = transcript.toolCalls
    .map(call => call.name)
    .filter(name => name !== 'Skill' && !allowed.has(name))
  return { ok: outside.length === 0, outside: [...new Set(outside)] }
}

/** A successful `kb_search` result holds `needle` (a title the seeded corpus gives the expected document). */
export function expectedResultRetrieved(
  transcript: Pick<Transcript, 'toolCalls'>,
  needle: string,
): boolean {
  return transcript.toolCalls.some(
    call =>
      call.ok &&
      call.name === 'kb_search' &&
      JSON.stringify(call.result).includes(needle),
  )
}
