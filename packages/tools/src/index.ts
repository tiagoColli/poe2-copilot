import { compareItemsTool } from './compare-items.ts'
import { importGuideLinksTool } from './import-guide-links.ts'
import { jobRunStatus, listJobs, runJob } from './jobs.ts'
import { kbSearch } from './kb-search.ts'
import { economyLeagues } from './economy-leagues.ts'
import { leagueState } from './league-state.ts'
import { ping } from './ping.ts'
import { createRegistry } from './registry.ts'

export {
  defineTool,
  requireDb,
  requireJobs,
  ToolError,
  toolJsonSchema,
  type Tool,
  type ToolContext,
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
])
