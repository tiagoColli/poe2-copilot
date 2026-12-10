/** The registry name of the tool that loads a specialist's instructions. */
export const LOAD_SKILL_TOOL = 'load_skill'

/** The part of a stored answer this module reads, without depending on the UI types. */
export type SkillPart = {
  type: string
  state?: string | undefined
  output?: unknown
  [key: string]: unknown
}

/** The specialists an answer loaded, in order, once each; a failed or unknown load does not count. */
export function loadedSkills(parts: readonly SkillPart[]): string[] {
  const names = new Set<string>()
  for (const part of parts) {
    if (part.type !== `tool-${LOAD_SKILL_TOOL}`) continue
    if (part.state !== 'output-available') continue
    const { output } = part
    if (typeof output !== 'object' || output === null) continue
    const { found, name } = output as { found?: unknown; name?: unknown }
    if (found === true && typeof name === 'string') names.add(name)
  }
  return [...names]
}
