import {
  compareGameVersions,
  parseGameVersion,
  type Logger,
  type ParsedGameVersion,
} from '@poe2/core'
import { desc, eq, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { NoGameVersionError, ReferenceDataError } from './reference-error.ts'
import { gameVersions } from './schema/game-versions.ts'

export type GameVersion = typeof gameVersions.$inferSelect

export type VersionDate = {
  version: string
  releasedAt: Date
  estimated: boolean
}

export type MovedVersion = { version: string; from: Date; to: Date }

export type Placement = {
  releasedAt: Date
  movedFrom?: Date
  movedBy?: VersionDate
  neighbours: MovedVersion[]
}

const setCommand = 'pnpm game-version:set <label> <date>'

function iso(date: Date): string {
  return date.toISOString()
}

function describe(row: VersionDate): string {
  return `${row.version} (${row.estimated ? 'estimated' : 'confirmed'}, ${iso(row.releasedAt)})`
}

function orderError(
  request: VersionDate,
  neighbour: VersionDate,
  problem: string,
): ReferenceDataError {
  return new ReferenceDataError(
    `release date ${iso(request.releasedAt)} for ${request.version} ${problem} ${describe(neighbour)}; correct the wrong one with ${setCommand}`,
  )
}

function addMs(date: Date, ms: number): Date {
  return new Date(date.getTime() + ms)
}

function latest(rows: readonly VersionDate[]): VersionDate | undefined {
  return rows.reduce<VersionDate | undefined>(
    (best, row) =>
      best === undefined || row.releasedAt > best.releasedAt ? row : best,
    undefined,
  )
}

function earliest(rows: readonly VersionDate[]): VersionDate | undefined {
  return rows.reduce<VersionDate | undefined>(
    (best, row) =>
      best === undefined || row.releasedAt < best.releasedAt ? row : best,
    undefined,
  )
}

function placeEstimate(
  request: VersionDate,
  below: readonly VersionDate[],
  above: readonly VersionDate[],
): Placement {
  const lower = latest(below)
  const upper = earliest(above)
  let releasedAt = request.releasedAt
  let movedBy: VersionDate | undefined
  if (upper !== undefined && releasedAt >= upper.releasedAt) {
    releasedAt = addMs(upper.releasedAt, -1)
    movedBy = upper
  }
  if (lower !== undefined && releasedAt <= lower.releasedAt) {
    releasedAt = addMs(lower.releasedAt, 1)
    movedBy = lower
  }
  if (
    lower !== undefined &&
    upper !== undefined &&
    !(releasedAt > lower.releasedAt && releasedAt < upper.releasedAt)
  ) {
    throw new ReferenceDataError(
      `release date ${iso(request.releasedAt)} for ${request.version} has no free millisecond between ${describe(lower)} and ${describe(upper)}; correct one of them with ${setCommand}`,
    )
  }
  if (movedBy === undefined) return { releasedAt, neighbours: [] }
  return { releasedAt, movedFrom: request.releasedAt, movedBy, neighbours: [] }
}

function walk(
  request: VersionDate,
  rows: readonly VersionDate[],
  direction: -1 | 1,
): MovedVersion[] {
  const moved: MovedVersion[] = []
  let bound = request.releasedAt
  for (const row of rows) {
    const inOrder =
      direction === -1 ? row.releasedAt < bound : row.releasedAt > bound
    if (inOrder) break
    if (!row.estimated) {
      throw orderError(
        request,
        row,
        direction === -1 ? 'leaves no room above' : 'leaves no room below',
      )
    }
    const to = addMs(bound, direction)
    moved.push({ version: row.version, from: row.releasedAt, to })
    bound = to
  }
  return moved
}

function placeConfirmed(
  request: VersionDate,
  below: readonly VersionDate[],
  above: readonly VersionDate[],
): Placement {
  const lower = latest(below.filter(row => !row.estimated))
  if (lower !== undefined && request.releasedAt <= lower.releasedAt) {
    throw orderError(request, lower, 'is not after')
  }
  const upper = earliest(above.filter(row => !row.estimated))
  if (upper !== undefined && request.releasedAt >= upper.releasedAt) {
    throw orderError(request, upper, 'is not before')
  }
  const downwards = [...below].sort((a, b) =>
    compareGameVersions(b.version, a.version),
  )
  const upwards = [...above].sort((a, b) =>
    compareGameVersions(a.version, b.version),
  )
  return {
    releasedAt: request.releasedAt,
    neighbours: [
      ...walk(request, downwards, -1).reverse(),
      ...walk(request, upwards, 1).reverse(),
    ],
  }
}

export function placeReleaseDate(
  request: VersionDate,
  others: readonly VersionDate[],
): Placement {
  const below = others.filter(
    row => compareGameVersions(row.version, request.version) < 0,
  )
  const above = others.filter(
    row => compareGameVersions(row.version, request.version) > 0,
  )
  return request.estimated
    ? placeEstimate(request, below, above)
    : placeConfirmed(request, below, above)
}

export async function findGameVersion(
  db: Db,
  version: string,
): Promise<GameVersion> {
  const [row] = await db
    .select()
    .from(gameVersions)
    .where(eq(gameVersions.version, version))
  if (row === undefined) {
    throw new ReferenceDataError(`unknown game version "${version}"`)
  }
  return row
}

/** The game version with the latest release date. */
export async function newestGameVersion(db: Db): Promise<GameVersion> {
  const [row] = await db
    .select()
    .from(gameVersions)
    .orderBy(desc(gameVersions.releasedAt))
    .limit(1)
  if (row === undefined) throw new NoGameVersionError()
  return row
}

function asVersionDate(row: GameVersion): VersionDate {
  return {
    version: row.version,
    releasedAt: row.releasedAt,
    estimated: row.releasedAtEstimated,
  }
}

async function lockedVersions(tx: Db): Promise<GameVersion[]> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('game_versions'))`)
  return tx.select().from(gameVersions)
}

async function store(
  tx: Db,
  rows: readonly GameVersion[],
  request: VersionDate,
  existing: GameVersion | undefined,
): Promise<{ row: GameVersion; placement: Placement }> {
  const placement = placeReleaseDate(
    request,
    rows.filter(row => row.version !== request.version).map(asVersionDate),
  )
  for (const neighbour of placement.neighbours) {
    await tx
      .update(gameVersions)
      .set({ releasedAt: neighbour.to })
      .where(eq(gameVersions.version, neighbour.version))
  }
  const values = {
    releasedAt: placement.releasedAt,
    releasedAtEstimated: request.estimated,
  }
  const [row] =
    existing === undefined
      ? await tx
          .insert(gameVersions)
          .values({ version: request.version, ...values })
          .returning()
      : await tx
          .update(gameVersions)
          .set(values)
          .where(eq(gameVersions.id, existing.id))
          .returning()
  if (row === undefined) {
    throw new ReferenceDataError(`game version ${request.version} vanished`)
  }
  return { row, placement }
}

function logMoves(
  log: Logger,
  request: VersionDate,
  placement: Placement | undefined,
): void {
  if (placement === undefined) return
  for (const neighbour of placement.neighbours) {
    log.warn(
      {
        version: neighbour.version,
        from: iso(neighbour.from),
        to: iso(neighbour.to),
        confirmedBy: request.version,
      },
      'estimated release date moved to keep version order',
    )
  }
  if (placement.movedBy !== undefined) {
    log.warn(
      {
        version: request.version,
        requestedAt: iso(request.releasedAt),
        storedAt: iso(placement.releasedAt),
        neighbour: placement.movedBy.version,
      },
      'release date moved to keep version order',
    )
  }
}

export type EnsureGameVersionOptions = {
  releasedAt: Date
  estimated: boolean
  log: Logger
}

export type EnsureGameVersionResult = {
  gameVersion: GameVersion
  parsed: ParsedGameVersion
  outcome: 'created' | 'confirmed' | 'unchanged'
  requestedAt: Date
  movedTo?: Date
  neighboursMoved: MovedVersion[]
}

export async function ensureGameVersion(
  db: Db,
  label: string,
  { releasedAt, estimated, log }: EnsureGameVersionOptions,
): Promise<EnsureGameVersionResult> {
  const parsed = parseGameVersion(label)
  if (!estimated && parsed.kind !== 'release') {
    throw new ReferenceDataError(
      `only a release label may confirm a release date: "${parsed.label}" is a ${parsed.kind}`,
    )
  }
  const request = { version: parsed.version, releasedAt, estimated }
  const { result, placement } = await db.transaction(async tx => {
    const rows = await lockedVersions(tx)
    const existing = rows.find(row => row.version === parsed.version)
    const unchanged = (gameVersion: GameVersion) => ({
      result: {
        gameVersion,
        parsed,
        outcome: 'unchanged' as const,
        requestedAt: releasedAt,
        neighboursMoved: [],
      },
      placement: undefined,
    })
    if (existing !== undefined && !existing.releasedAtEstimated) {
      if (
        !estimated &&
        existing.releasedAt.getTime() !== releasedAt.getTime()
      ) {
        log.warn(
          {
            version: parsed.version,
            requestedAt: iso(releasedAt),
            storedAt: iso(existing.releasedAt),
          },
          'a confirmed release date is never changed by an importer',
        )
      }
      return unchanged(existing)
    }
    if (existing !== undefined && estimated) return unchanged(existing)
    const { row, placement } = await store(tx, rows, request, existing)
    return {
      result: {
        gameVersion: row,
        parsed,
        outcome:
          existing === undefined
            ? ('created' as const)
            : ('confirmed' as const),
        requestedAt: releasedAt,
        ...(placement.movedBy === undefined
          ? {}
          : { movedTo: placement.releasedAt }),
        neighboursMoved: placement.neighbours,
      },
      placement,
    }
  })
  logMoves(log, request, placement)
  return result
}

export type SetGameVersionResult = {
  gameVersion: GameVersion
  outcome: 'created' | 'confirmed' | 'updated' | 'unchanged'
  neighboursMoved: MovedVersion[]
}

export async function setGameVersion(
  db: Db,
  label: string,
  releasedAt: Date,
  log: Logger,
): Promise<SetGameVersionResult> {
  const parsed = parseGameVersion(label)
  if (parsed.kind !== 'release') {
    throw new ReferenceDataError(
      `a release date is set on a release label: "${parsed.label}" is a ${parsed.kind}`,
    )
  }
  const request = { version: parsed.version, releasedAt, estimated: false }
  const { result, placement } = await db.transaction(
    async (
      tx,
    ): Promise<{ result: SetGameVersionResult; placement?: Placement }> => {
      const rows = await lockedVersions(tx)
      const existing = rows.find(row => row.version === parsed.version)
      if (
        existing !== undefined &&
        !existing.releasedAtEstimated &&
        existing.releasedAt.getTime() === releasedAt.getTime()
      ) {
        return {
          result: {
            gameVersion: existing,
            outcome: 'unchanged',
            neighboursMoved: [],
          },
        }
      }
      const { row, placement } = await store(tx, rows, request, existing)
      return {
        result: {
          gameVersion: row,
          outcome:
            existing === undefined
              ? 'created'
              : existing.releasedAtEstimated
                ? 'confirmed'
                : 'updated',
          neighboursMoved: placement.neighbours,
        },
        placement,
      }
    },
  )
  logMoves(log, request, placement)
  return result
}
