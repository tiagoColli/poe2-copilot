export { casing } from './casing.ts'
export { createDb, type Db, type DbHandle, type DbOptions } from './client.ts'
export { bytea, id, timestamps } from './columns.ts'
export {
  deleteMissingDocs,
  DocStoreError,
  upsertDoc,
  type Doc,
  type DocInput,
  type DocKind,
  type DocStatus,
  type UpsertDocResult,
} from './docs.ts'
export {
  ensureGameVersion,
  setGameVersion,
  type EnsureGameVersionOptions,
  type EnsureGameVersionResult,
  type GameVersion,
  type MovedVersion,
  type SetGameVersionResult,
} from './game-versions.ts'
export {
  createHttpCacheStore,
  purgeExpiredHttpCache,
} from './http-cache-store.ts'
export {
  createRawStore,
  RAW_STORE_ALARM_BYTES,
  rawStoreUsage,
  type RawStoreOptions,
  type RawStoreUsage,
} from './raw-store.ts'
export { installJobSchema, JOB_SCHEMA } from './jobs-schema.ts'
export { migrateDatabase, type MigrateResult } from './migrate.ts'
export {
  importVersion,
  latestForVersion,
  ReferenceDataError,
  upsertLeague,
  type ImportRow,
  type LeagueInput,
} from './reference.ts'
export {
  docChunks,
  docMentions,
  docs,
  gameVersions,
  httpCache,
  leagues,
  rawObjects,
  refMods,
} from './schema/index.ts'
export {
  versionedRefTable,
  type VersionedRefTable,
} from './schema/versioned-ref-table.ts'
