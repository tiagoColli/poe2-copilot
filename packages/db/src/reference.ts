import {
  and,
  asc,
  desc,
  DrizzleQueryError,
  eq,
  exists,
  getTableColumns,
  getTableName,
  lte,
  sql,
  type SQL,
} from 'drizzle-orm'
import type { PgColumn } from 'drizzle-orm/pg-core'
import type { Db } from './client.ts'
import { ReferenceDataError } from './reference-error.ts'
import { gameVersions } from './schema/game-versions.ts'
import { leagues } from './schema/leagues.ts'
import {
  refKeyNames,
  type VersionedRefTable,
} from './schema/versioned-ref-table.ts'

export { ReferenceDataError }

export type ImportRow<T extends VersionedRefTable> = Omit<
  T['$inferInsert'],
  'id' | 'gameVersionId' | 'data' | 'createdAt' | 'updatedAt'
> & { data: object | string | number | boolean }

type Row = Readonly<Record<string, unknown>>

const importChunkSize = 1000

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size))
  }
  return chunks
}

export function findDuplicateKeys(
  rows: readonly Row[],
  keys: readonly string[],
): unknown[][] {
  const seen = new Set<string>()
  const reported = new Map<string, unknown[]>()
  for (const row of rows) {
    const tuple = keys.map(key => row[key])
    const id = JSON.stringify(tuple)
    if (seen.has(id)) {
      if (!reported.has(id)) reported.set(id, tuple)
    } else {
      seen.add(id)
    }
  }
  return [...reported.values()]
}

function keyColumns(table: VersionedRefTable): PgColumn[] {
  const columns: Record<string, PgColumn> = getTableColumns(table)
  return refKeyNames(table).map(key => {
    const column = columns[key]
    if (column === undefined) throw new Error(`no column ${key}`)
    return column
  })
}

export function missingKeysCondition(
  table: VersionedRefTable,
  versionId: string,
  rows: readonly Row[],
): SQL {
  const keys = refKeyNames(table)
  const tuple = sql.join(keyColumns(table), sql`, `)
  const arrays = sql.join(
    keys.map(key => sql`${sql.param(rows.map(row => row[key]))}::text[]`),
    sql`, `,
  )
  return sql`${table.gameVersionId} = ${versionId} and (${tuple}) not in (select * from unnest(${arrays}))`
}

export function importLockKey(
  table: VersionedRefTable,
  versionId: string,
): SQL {
  return sql`hashtextextended(${getTableName(table)}::text || ':' || ${versionId}::text, 0)`
}

async function findGameVersion(
  db: Db,
  version: string,
): Promise<typeof gameVersions.$inferSelect> {
  const [row] = await db
    .select()
    .from(gameVersions)
    .where(eq(gameVersions.version, version))
  if (row === undefined) {
    throw new ReferenceDataError(`unknown game version "${version}"`)
  }
  return row
}

export async function upsertGameVersion(
  db: Db,
  { version, releasedAt }: { version: string; releasedAt: Date },
): Promise<typeof gameVersions.$inferSelect> {
  const [row] = await db
    .insert(gameVersions)
    .values({ version, releasedAt })
    .onConflictDoUpdate({
      target: gameVersions.version,
      set: { releasedAt },
      setWhere: distinct(gameVersions.releasedAt, releasedAt),
    })
    .returning()
  return row ?? findGameVersion(db, version)
}

export type LeagueInput = {
  name: string
  realm: string
  active: boolean
  startsAt?: Date | null
  endsAt?: Date | null
  gameVersion?: string | null
}

export async function upsertLeague(
  db: Db,
  { name, realm, active, startsAt, endsAt, gameVersion }: LeagueInput,
): Promise<typeof leagues.$inferSelect> {
  const gameVersionId =
    typeof gameVersion === 'string'
      ? (await findGameVersion(db, gameVersion)).id
      : gameVersion
  const changes = Object.fromEntries(
    Object.entries({ active, startsAt, endsAt, gameVersionId }).filter(
      ([, value]) => value !== undefined,
    ),
  ) as Partial<typeof leagues.$inferInsert>
  const columns: Record<string, PgColumn> = getTableColumns(leagues)
  const changed = Object.entries(changes).map(([field, value]) => {
    const column = columns[field]
    if (column === undefined) throw new Error(`no column ${field}`)
    return distinct(column, value)
  })
  const [row] = await db
    .insert(leagues)
    .values({ name, realm, ...changes, active })
    .onConflictDoUpdate({
      target: [leagues.name, leagues.realm],
      set: changes,
      setWhere: sql`(${sql.join(changed, sql` or `)})`,
    })
    .returning()
  if (row !== undefined) return row
  const [existing] = await db
    .select()
    .from(leagues)
    .where(and(eq(leagues.name, name), eq(leagues.realm, realm)))
  if (existing === undefined)
    throw new ReferenceDataError(`league ${name}/${realm} vanished`)
  return existing
}

function distinct(column: PgColumn, value: unknown): SQL {
  return sql`${column} is distinct from ${sql.param(value, column)}`
}

function describeKeys(keys: readonly string[], tuple: readonly unknown[]) {
  return keys.map((key, i) => `${key}=${String(tuple[i])}`).join(', ')
}

export async function importVersion<T extends VersionedRefTable>(
  db: Db,
  table: T,
  version: string,
  rows: readonly ImportRow<T>[],
  { allowEmpty = false }: { allowEmpty?: boolean } = {},
): Promise<{ upserted: number; deleted: number }> {
  const name = getTableName(table)
  const keys = refKeyNames(table)
  const records = rows as readonly Row[]
  if (records.length === 0 && !allowEmpty) {
    throw new ReferenceDataError(
      `refusing to import an empty snapshot into ${name} for ${version}; pass { allowEmpty: true }`,
    )
  }
  records.forEach((row, index) => {
    const key = keys.find(column => typeof row[column] !== 'string')
    if (key !== undefined) {
      throw new ReferenceDataError(
        `key columns must be strings: ${name} input row ${String(index)} has ${key}=${String(row[key])}`,
      )
    }
  })
  const duplicates = findDuplicateKeys(records, keys)
  if (duplicates.length > 0) {
    throw new ReferenceDataError(
      `duplicate keys in ${name} input: ${duplicates.map(tuple => describeKeys(keys, tuple)).join('; ')}`,
    )
  }

  const target: VersionedRefTable = table
  const failed = (step: string) => (error: unknown) => {
    const cause = error instanceof DrizzleQueryError ? error.cause : error
    const reason = cause instanceof Error ? cause.message : String(cause)
    return new ReferenceDataError(
      `import into ${name} for ${version} failed ${step}: ${reason}`,
      { cause },
    )
  }
  return db.transaction(async tx => {
    const versionId = (await findGameVersion(tx, version)).id
    await tx.execute(
      sql`select pg_advisory_xact_lock(${importLockKey(target, versionId)})`,
    )
    const parts = chunk(records, importChunkSize)
    let upserted = 0
    for (const [index, part] of parts.entries()) {
      const values = part.map(row => ({
        ...Object.fromEntries(keys.map(key => [key, row[key]])),
        data: row['data'],
        gameVersionId: versionId,
      })) as (typeof target.$inferInsert)[]
      const result = await tx
        .insert(target)
        .values(values)
        .onConflictDoUpdate({
          target: [target.gameVersionId, ...keyColumns(target)],
          set: { data: sql`excluded.data` },
          setWhere: sql`${target.data} is distinct from excluded.data`,
        })
        .catch((error: unknown) => {
          throw failed(
            `at chunk ${String(index + 1)} of ${String(parts.length)}`,
          )(error)
        })
      upserted += result.rowCount ?? 0
    }
    const deleted = await tx
      .delete(target)
      .where(missingKeysCondition(target, versionId, records))
      .catch((error: unknown) => {
        throw failed('while deleting missing keys')(error)
      })
    return { upserted, deleted: deleted.rowCount ?? 0 }
  })
}

export async function latestForVersion<T extends VersionedRefTable>(
  db: Db,
  table: T,
  version: string,
): Promise<T['$inferSelect'][]> {
  const { id } = await findGameVersion(db, version)
  const target: VersionedRefTable = table
  const releasedAt = db
    .select({ releasedAt: gameVersions.releasedAt })
    .from(gameVersions)
    .where(eq(gameVersions.id, id))
  const source = db
    .select({ id: gameVersions.id })
    .from(gameVersions)
    .where(
      and(
        lte(gameVersions.releasedAt, sql`(${releasedAt})`),
        exists(
          db
            .select({ one: sql`1` })
            .from(target)
            .where(eq(target.gameVersionId, gameVersions.id)),
        ),
      ),
    )
    .orderBy(desc(gameVersions.releasedAt))
    .limit(1)
  const rows = await db
    .select()
    .from(target)
    .where(sql`${target.gameVersionId} = (${source})`)
    .orderBy(...keyColumns(target).map(column => asc(column)))
  return rows
}
