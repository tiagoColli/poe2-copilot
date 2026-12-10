import { compareItemsTool } from './compare-items.ts'
import { importGuideLinksTool } from './import-guide-links.ts'
import { jobRunStatus, listJobs, runJob } from './jobs.ts'
import { kbSearch } from './kb-search.ts'
import { loadSkill } from './load-skill.ts'
import { memorySave } from './memory-save.ts'
import { economyLeagues } from './economy-leagues.ts'
import { leagueState } from './league-state.ts'
import { ping } from './ping.ts'
import { createRegistry } from './registry.ts'

export {
  defineTool,
  requireDb,
  requireJobs,
  requireUser,
  ToolError,
  toolJsonSchema,
  type Surface,
  type TimeoutClass,
  type Tool,
  type ToolContext,
  type ToolMeta,
  type ToolSettings,
  type ToolTurn,
  type ToolUser,
} from './define.ts'
export {
  createRegistry,
  type CallResult,
  type Issue,
  type RegisteredTool,
  type Registry,
} from './registry.ts'

export { economyLeagues, type EconomyLeaguesOutput } from './economy-leagues.ts'
export {
  leagueState,
  leagueStateOf,
  type LeagueStateInput,
  type LeagueStateOutput,
} from './league-state.ts'
export {
  compareItemsTool,
  compareItemTexts,
  type CompareItemsInput,
} from './compare-items.ts'
export { createLoadSkill, loadSkill } from './load-skill.ts'
export { originFromStamp, type SourceStamp } from './sourced.ts'
export { originSchema, withOrigins, type Origin } from '@poe2/shapes'
export {
  CHAT_FRESHNESS_LINE,
  mapToolNames,
  readRouterTable,
  ROUTER_HEADER,
  skillToolNames,
  splitFrontmatter,
  type RouterRow,
} from './skills.ts'
export { sourceToolError } from './source-errors.ts'

// Adding a tool: one file in this folder and one entry in this list.
export const registry = createRegistry([
  ping,
  leagueState,
  economyLeagues,
  kbSearch,
  importGuideLinksTool,
  listJobs,
  runJob,
  jobRunStatus,
  compareItemsTool,
  loadSkill,
  memorySave,
])
export {
  CHAT_EXCLUDED,
  SKILLS_DIR,
  SkillCatalogError,
  defaultSkillCatalog,
  loadSkillCatalog,
  type SkillCatalog,
  type SkillEntry,
} from './skill-catalog.ts'
