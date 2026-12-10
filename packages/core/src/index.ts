export const name = 'core'

export {
  ConfigError,
  adminConfigSchema,
  chatSettingsSchema,
  jobSettingsSchema,
  configSchema,
  databaseConfigSchema,
  loadConfig,
  loadDatabaseConfig,
  parseConfig,
  rawStoreConfigSchema,
  requireConfigKeys,
  secretKeys,
  type ChatSettings,
  type Config,
  type DatabaseConfig,
  type Env,
  type JobSettings,
  type RawStoreConfig,
} from './config.ts'
export { findRepoRoot, loadEnvFile } from './env-file.ts'
export {
  LOAD_SKILL_TOOL,
  loadedSkills,
  type SkillPart,
} from './loaded-skills.ts'
export {
  compareGameVersions,
  GameVersionLabelError,
  parseGameVersion,
  type GameVersionKind,
  type ParsedGameVersion,
} from './game-version.ts'
export {
  isHardcoreLeague,
  leagueDay,
  leagueDayOfDate,
  POE2_REALM,
} from './league.ts'
export {
  blankMemoryInBlock,
  DELETED_MEMORY_TEXT,
  DEFAULT_MEMORY_MAX_ENTRIES,
  MEMORY_TEXT_MAX_CHARS,
  memoryTextSchema,
  normalizeMemoryText,
} from './memory.ts'
export {
  memoryChangeSchema,
  NOTED_HEADING,
  NOTED_MAX_LINES,
  renderNoted,
  type MemoryChange,
} from './memory-noted.ts'
export { logContext, withLogContext, type LogContext } from './log-context.ts'
export {
  createLogger,
  loggerSettings,
  scrubEnvSecrets,
  withoutDbValues,
  scrubSecrets,
  type Logger,
  type LoggerSettings,
} from './logger.ts'
export * from './guide-link/index.ts'
export * from './http/index.ts'
export * from './raw/index.ts'
export * from './item-compare/index.ts'
export * from './item-text/index.ts'
export * from './pasted-items/index.ts'
export * from './price-estimate/index.ts'
export * from './trade/index.ts'
export {
  createRedactor,
  MAX_TEXT_LENGTH,
  MAX_VALUE_BYTES,
  PROTECT_WINDOW,
  type JsonValue,
  type RedactedError,
  type Redactor,
  type RunRedactor,
} from './redact.ts'
export { findRepoeLabel, type RepoeLabelResult } from './repoe/label.ts'
export {
  renderMod,
  stripMarkup,
  type ModStat,
  type RenderedMod,
  type StatCondition,
  type StatTranslation,
  type StatValueHandler,
  type StatVariant,
} from './repoe/render-mod.ts'
export {
  bridgeTemplate,
  buildStatBridge,
  modValueFit,
  type BridgeMethod,
  type BridgeModStat,
  type BridgeTradeStat,
  type BridgeTranslation,
  type ModValueFit,
  type ModValueFitInput,
  type StatBridge,
  type StatBridgeInput,
  type StatBridgeReport,
  type StatBridgeRow,
  type StatRange,
  type TradeGroupCounts,
  type UnmatchedReason,
} from './repoe/stat-bridge.ts'
export { rankTiers, type TierInput, type Tiered } from './repoe/tiers.ts'
export { treeLag, treeLagMessage, type TreeLag } from './tree/lag.ts'
export {
  nodeFlags,
  nodeKind,
  TREE_NODE_KINDS,
  type TreeNodeKind,
} from './tree/node-kind.ts'
export {
  pickTreeTag,
  type SkippedTreeTag,
  type TreeTagResult,
} from './tree/tag.ts'
export { appVersion } from './version.ts'
