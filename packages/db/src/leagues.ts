import { leagueDay, POE2_REALM } from '@poe2/core'
import { and, asc, desc, eq, isNotNull, lte, sql, type SQL } from 'drizzle-orm'
import type { Db } from './client.ts'
import { ReferenceDataError } from './reference-error.ts'
import { gameVersions } from './schema/game-versions.ts'
import { leagues } from './schema/leagues.ts'

export type League = typeof leagues.$inferSelect

export type ListedLeagueInput = {
  name: string
  hardcore: boolean
  fromNinja: boolean
  seenAt: Date
}

export type SyncLeaguesInput = {
  listed: readonly ListedLeagueInput[]
  firstRun: boolean
}

export type InsertedLeague = { name: string; startsAt: Date | null }

export type SyncLeaguesResult = {
  inserted: InsertedLeague[]
  estimated: string[]
  deactivated: string[]
  unlinked: string[]
  written: number
}

export type LeagueState = {
  id: string
  name: string
  realm: string
  active: boolean
  hardcore: boolean
  startsAt: Date | null
  startsAtEstimated: boolean
  gameVersion: string | null
  /** When a source last listed the league; null if none has. */
  importedAt: Date | null
}

function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function listedTwice(names: readonly string[]): string | undefined {
  return names.find((name, index) => names.indexOf(name) !== index)
}

function namesIn(names: readonly string[]): SQL {
  return sql`${leagues.name} in (select unnest(${sql.param(names)}::text[]))`
}

function namesNotIn(names: readonly string[]): SQL {
  return sql`${leagues.name} not in (select unnest(${sql.param(names)}::text[]))`
}

/**
 * Links each poe2 league with a start to the newest game version released
 * at or before it, and returns the names with a start and no such version.
 */
export async function linkGameVersions(
  db: Db,
  names?: readonly string[],
): Promise<string[]> {
  const scope = and(
    eq(leagues.realm, POE2_REALM),
    isNotNull(leagues.startsAt),
    names === undefined ? undefined : namesIn(names),
  )
  const newest = sql`(select ${gameVersions.id} from ${gameVersions} where ${gameVersions.releasedAt} <= ${leagues.startsAt} order by ${gameVersions.releasedAt} desc limit 1)`
  await db
    .update(leagues)
    .set({ gameVersionId: newest })
    .where(and(scope, sql`${leagues.gameVersionId} is distinct from ${newest}`))
  const unlinked = await db
    .select({ name: leagues.name })
    .from(leagues)
    .where(and(scope, sql`${leagues.gameVersionId} is null`))
    .orderBy(asc(leagues.name))
  return unlinked.map(row => row.name)
}

/**
 * Applies one reading of the league lists: poe.ninja's list alone decides
 * which leagues are active, and a start date is only ever written on insert.
 */
export async function syncLeagues(
  db: Db,
  { listed, firstRun }: SyncLeaguesInput,
): Promise<SyncLeaguesResult> {
  const ninjaNames = listed
    .filter(league => league.fromNinja)
    .map(league => league.name)
  if (ninjaNames.length === 0) {
    throw new ReferenceDataError(
      'refusing to sync leagues without a poe.ninja list: every league would be deactivated',
    )
  }
  const twice = listedTwice(listed.map(league => league.name))
  if (twice !== undefined) {
    throw new ReferenceDataError(
      `refusing to sync leagues: "${twice}" is listed twice`,
    )
  }
  return db.transaction(async tx => {
    const before = await tx
      .select({ name: leagues.name })
      .from(leagues)
      .where(eq(leagues.realm, POE2_REALM))
    const known = new Set(before.map(row => row.name))

    const deactivated = await tx
      .update(leagues)
      .set({ active: false })
      .where(
        and(
          eq(leagues.realm, POE2_REALM),
          eq(leagues.active, true),
          namesNotIn(ninjaNames),
        ),
      )
      .returning({ name: leagues.name })

    const written = await tx
      .insert(leagues)
      .values(
        listed.map(league => ({
          name: league.name,
          realm: POE2_REALM,
          hardcore: league.hardcore,
          active: league.fromNinja,
          lastSeenAt: league.seenAt,
          startsAt: firstRun ? null : league.seenAt,
          startsAtEstimated: true,
        })),
      )
      .onConflictDoUpdate({
        target: [leagues.name, leagues.realm],
        set: {
          active: sql`excluded.active`,
          hardcore: sql`excluded.hardcore`,
          lastSeenAt: sql`excluded.last_seen_at`,
        },
      })
      .returning({ name: leagues.name, startsAt: leagues.startsAt })

    const inserted = written
      .filter(row => !known.has(row.name))
      .sort((a, b) => byText(a.name, b.name))
    const unlinked = await linkGameVersions(tx)
    return {
      inserted,
      estimated: inserted
        .filter(row => row.startsAt !== null)
        .map(row => row.name),
      deactivated: deactivated.map(row => row.name).sort(byText),
      unlinked,
      written: written.length,
    }
  })
}

async function versionLabel(db: Db, id: string | null): Promise<string | null> {
  if (id === null) return null
  const [row] = await db
    .select({ version: gameVersions.version })
    .from(gameVersions)
    .where(eq(gameVersions.id, id))
  return row?.version ?? null
}

/** Sets a league's start by hand; the daily sync never changes it again. */
export async function setLeagueStart(
  db: Db,
  { name, startsAt }: { name: string; startsAt: Date },
): Promise<{ league: League; gameVersion: string | null }> {
  if (Number.isNaN(startsAt.getTime())) {
    throw new RangeError('startsAt is an invalid date')
  }
  return db.transaction(async tx => {
    const [updated] = await tx
      .update(leagues)
      .set({ startsAt, startsAtEstimated: false })
      .where(and(eq(leagues.name, name), eq(leagues.realm, POE2_REALM)))
      .returning({ id: leagues.id })
    if (updated === undefined) {
      throw new ReferenceDataError(`unknown league "${name}"`)
    }
    await linkGameVersions(tx, [name])
    const [league] = await tx
      .select()
      .from(leagues)
      .where(eq(leagues.id, updated.id))
    if (league === undefined) {
      throw new ReferenceDataError(`league "${name}" vanished`)
    }
    return { league, gameVersion: await versionLabel(tx, league.gameVersionId) }
  })
}

export type LeagueQuery = { name: string } | { now: Date }

/**
 * One league by exact name, or the league that is current at `now`: the
 * active softcore league with the latest start that is not after `now`.
 */
export async function findLeagueState(
  db: Db,
  query: LeagueQuery,
): Promise<LeagueState | undefined> {
  const where =
    'now' in query
      ? and(
          eq(leagues.realm, POE2_REALM),
          eq(leagues.active, true),
          eq(leagues.hardcore, false),
          lte(leagues.startsAt, query.now),
        )
      : and(eq(leagues.realm, POE2_REALM), eq(leagues.name, query.name))
  const [row] = await db
    .select({
      id: leagues.id,
      name: leagues.name,
      realm: leagues.realm,
      active: leagues.active,
      hardcore: leagues.hardcore,
      startsAt: leagues.startsAt,
      startsAtEstimated: leagues.startsAtEstimated,
      gameVersion: gameVersions.version,
      lastSeenAt: leagues.lastSeenAt,
    })
    .from(leagues)
    .leftJoin(gameVersions, eq(gameVersions.id, leagues.gameVersionId))
    .where(where)
    .orderBy(desc(leagues.startsAt), asc(leagues.name))
    .limit(1)
  if (row === undefined) return undefined
  const { lastSeenAt, ...state } = row
  return { ...state, importedAt: lastSeenAt }
}

export async function leagueDayOf(
  db: Db,
  name: string,
  at: Date,
): Promise<number | null> {
  const state = await findLeagueState(db, { name })
  if (state === undefined) {
    throw new ReferenceDataError(`unknown league "${name}"`)
  }
  return leagueDay(state.startsAt, at)
}
