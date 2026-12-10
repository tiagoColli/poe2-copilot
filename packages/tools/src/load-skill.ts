import { LOAD_SKILL_TOOL } from '@poe2/core'
import { loadSkillOutput } from '@poe2/shapes'
import { z } from 'zod'
import { defineTool } from './define.ts'
import { defaultSkillCatalog, type SkillCatalog } from './skill-catalog.ts'
import { CHAT_FRESHNESS_LINE } from './skills.ts'

/** A `load_skill` tool over a catalog; the registered one reads this repository's skills. */
export function createLoadSkill(getCatalog: () => Promise<SkillCatalog>) {
  return defineTool({
    name: LOAD_SKILL_TOOL,
    description:
      "Loads a specialist's instructions. Call it with a name from the Specialists list before answering a question that specialist covers. An unknown name returns the names that exist.",
    offeredIn: ['chat'],
    input: z.object({
      name: z
        .string()
        .trim()
        .min(1)
        .describe('The specialist, such as economy.'),
    }),
    output: loadSkillOutput,
    handler: async ({ name }) => {
      const catalog = await getCatalog()
      const available = catalog.index.map(entry => entry.name)
      const body = catalog.get(name)
      if (body === undefined) return { name, found: false, available }
      return {
        name,
        found: true,
        instructions: `${body.trimEnd()}\n\n${CHAT_FRESHNESS_LINE}\n`,
        available,
      }
    },
  })
}

export const loadSkill = createLoadSkill(defaultSkillCatalog)
