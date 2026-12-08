import { desc, DrizzleQueryError, sql, type SQL } from 'drizzle-orm'
import type { Db } from './client.ts'
import { textSearchConfig } from './columns.ts'
import { docChunks } from './schema/doc-chunks.ts'
import { docs, type DocKind, type DocStatus } from './schema/docs.ts'
import { gameVersions } from './schema/game-versions.ts'

export type QueryTerm = { text: string; phrase: boolean }

const CONTROL_CHARACTERS = /\p{Cc}/gu
const QUOTED_OR_WORD = /"([^"]*)"|([^\s"]+)/g

export const MAX_TERMS = 20

/**
 * Splits a question into terms: text inside a pair of double quotes is one
 * phrase, everything else is a word. No operator is read, and lexing is left
 * to Postgres. Control characters count as whitespace because Postgres
 * refuses a NUL in a parameter. Only the first `MAX_TERMS` distinct terms
 * are kept, which bounds the size of the search statement.
 */
export function splitQuestion(query: string): QueryTerm[] {
  const terms = new Map<string, QueryTerm>()
  for (const [, quoted, word] of query
    .replace(CONTROL_CHARACTERS, ' ')
    .matchAll(QUOTED_OR_WORD)) {
    if (terms.size === MAX_TERMS) break
    const phrase = quoted !== undefined
    const text = (quoted ?? word ?? '').trim().replace(/\s+/g, ' ')
    const key = `${phrase ? 'phrase' : 'word'}:${text.toLowerCase()}`
    if (text !== '' && !terms.has(key)) terms.set(key, { text, phrase })
  }
  return [...terms.values()]
}

/** A tsvector holds at most 1 MB; one oversized `meta` must not fail every search. */
export const MAX_META_CHARS = 10_000

/** Guide-link `meta` keys left out of the searched text: our assessment. */
export const UNSEARCHED_META_KEYS = ['relevance', 'risk', 'rank'] as const

const unsearchedKeys = sql.raw(
  `array[${UNSEARCHED_META_KEYS.map(key => `'${key}'`).join(', ')}]`,
)

export const RANKING = { versionBoost: 0.1, trusted: 1.1, stale: 0.8 }

export class UnknownGameVersionError extends Error {
  override name = 'UnknownGameVersionError'

  constructor(version: string, newest: string | null) {
    super(
      `unknown game version "${version}"; ${
        newest === null
          ? 'no game version is known yet'
          : `the newest known is ${newest}`
      }`,
    )
  }
}

/** The search statement failed; `cause` is the database error, without the statement or its parameters. */
export class SearchFailedError extends Error {
  override name = 'SearchFailedError'

  constructor(error: unknown) {
    const cause = error instanceof DrizzleQueryError ? error.cause : error
    super('the search statement failed', { cause })
  }
}

export type SearchDocsParams = {
  query: string
  kind?: DocKind | undefined
  gameVersion?: string | undefined
  limit: number
}

export type DocHit = {
  docId: string
  title: string
  kind: DocKind
  url: string | null
  author: string | null
  publishedAt: Date | null
  status: DocStatus
  source: string
  fetchedAt: Date
  meta: Record<string, unknown>
  gameVersion: string | null
  versionsBehind: number | null
  headingPath: string | null
  snippet: string | null
  score: number
}

export type SearchDocsResult = {
  results: DocHit[]
  newestGameVersion: string | null
}

type Queries = { en: SQL; pt: SQL; si: SQL }

type HitRow = {
  id: string
  title: string
  kind: DocKind
  url: string | null
  author: string | null
  published_at: Date | string | null
  status: DocStatus
  source: string
  fetched_at: Date | string
  meta: Record<string, unknown>
  game_version: string | null
  versions_behind: number | null
  heading_path: string | null
  snippet: string | null
  score: number
}

const HEADLINE_OPTIONS =
  'StartSel="", StopSel="", MaxFragments=2, MaxWords=30, MinWords=10, FragmentDelimiter=" … "'

function termQuery(config: string, term: QueryTerm): SQL {
  const fn = sql.raw(term.phrase ? 'phraseto_tsquery' : 'plainto_tsquery')
  return sql`${fn}(${sql.raw(`'${config}'::regconfig`)}, ${term.text}::text)`
}

function anyWord(config: string, terms: readonly QueryTerm[]): SQL {
  const queries = sql.join(
    terms.map(term => termQuery(config, term)),
    sql` || `,
  )
  return sql`(${queries})`
}

export function buildQueries(terms: readonly QueryTerm[]): Queries {
  return {
    en: anyWord('english', terms),
    pt: anyWord('portuguese', terms),
    si: anyWord('simple', terms),
  }
}

// Three branches, not a `case`: a `case` cannot use the GIN index.
function matches(language: SQL, vector: SQL, q: Queries): SQL {
  return sql`((${language} = 'en' and ${vector} @@ ${q.en})
    or (${language} = 'pt' and ${vector} @@ ${q.pt})
    or (${language} is distinct from 'en' and ${language} is distinct from 'pt'
      and ${vector} @@ ${q.si}))`
}

function queryOf(language: SQL, q: Queries): SQL {
  return sql`(case ${language} when 'en' then ${q.en} when 'pt' then ${q.pt} else ${q.si} end)`
}

export function chunkHits(q: Queries, filters: SQL): SQL {
  const language = sql`c.language`
  return sql`select distinct on (c.doc_id) c.doc_id, c.heading_path, c.text,
      ts_rank(c.search, ${queryOf(language, q)}, 1) as score
    from ${docChunks} c join ${docs} d on d.id = c.doc_id
    where ${matches(language, sql`c.search`, q)} and ${filters}
    order by c.doc_id, score desc, c.ordinal`
}

function docHits(q: Queries, filters: SQL): SQL {
  const language = sql`d.language`
  const metaText = sql`(select left(string_agg(v #>> '{}', ' '), ${MAX_META_CHARS})
    from jsonb_path_query(d.meta - ${unsearchedKeys}, 'strict $.**') v
    where jsonb_typeof(v) = 'string')`
  const meta = sql`to_tsvector(${textSearchConfig(language)}, coalesce(${metaText}, ''))`
  const hits = (vector: SQL, kindTest: SQL) =>
    sql`select d.id as doc_id, ts_rank(${vector}, ${queryOf(language, q)}, 1) as score
      from ${docs} d
      where ${kindTest} and ${matches(language, vector, q)} and ${filters}`
  return sql`${hits(sql`d.search`, sql`d.kind <> 'guide_link'`)}
    union all
    ${hits(sql`(d.search || setweight(${meta}, 'B'))`, sql`d.kind = 'guide_link'`)}`
}

function filtersOf(kind: DocKind | undefined, versionId: string | null): SQL {
  return sql.join(
    [
      sql`true`,
      ...(kind === undefined ? [] : [sql`d.kind = ${kind}`]),
      ...(versionId === null
        ? []
        : [sql`d.game_version_id = ${versionId}::uuid`]),
    ],
    sql` and `,
  )
}

function rankedVersions(): SQL {
  return sql`select id, version,
      (row_number() over (order by released_at desc) - 1)::int as behind
    from ${gameVersions}`
}

function versionFactor(): SQL {
  return sql`(case when gv.behind is null then 1
    else 1 + ${RANKING.versionBoost}::float8 / (1 + gv.behind) end)`
}

function trustFactor(): SQL {
  return sql`(case when d.kind = 'patch_note' or d.status = 'reviewed'
      then ${RANKING.trusted}::float8
    when d.status = 'stale' then ${RANKING.stale}::float8
    else 1 end)`
}

function scoredHits(q: Queries, filters: SQL): SQL {
  const best = sql`greatest(coalesce(ch.score, 0), coalesce(dh.score, 0))`
  return sql`with chunk_hits as (${chunkHits(q, filters)}),
    doc_hits as (${docHits(q, filters)}),
    versions as (${rankedVersions()}),
    scored as (
      select d.id, d.title, d.kind, d.url, d.author, d.published_at, d.status,
        d.source, d.fetched_at, d.meta, d.language,
        gv.version as game_version, gv.behind as versions_behind,
        ch.heading_path, coalesce(ch.text, d.summary) as snippet_text,
        ${best} * ${versionFactor()} * ${trustFactor()} as score
      from (select doc_id from chunk_hits union select doc_id from doc_hits) h
      join ${docs} d on d.id = h.doc_id
      left join versions gv on gv.id = d.game_version_id
      left join chunk_hits ch on ch.doc_id = d.id
      left join doc_hits dh on dh.doc_id = d.id
    )`
}

function searchStatement(q: Queries, filters: SQL, limit: number): SQL {
  const order = sql`score desc, published_at desc nulls last, id`
  return sql`${scoredHits(q, filters)},
    top as (select * from scored order by ${order} limit ${limit})
    select top.id, top.title, top.kind, top.url, top.author, top.published_at,
      top.status, top.source, top.fetched_at, top.meta, top.game_version,
      top.versions_behind, top.heading_path, top.score,
      case when top.snippet_text is null then null
        else ts_headline(${textSearchConfig(sql`top.language`)}, top.snippet_text,
          ${queryOf(sql`top.language`, q)}, ${HEADLINE_OPTIONS}) end as snippet
    from top order by ${order}`
}

function toHit(row: HitRow): DocHit {
  return {
    docId: row.id,
    title: row.title,
    kind: row.kind,
    url: row.url,
    author: row.author,
    publishedAt: row.published_at === null ? null : new Date(row.published_at),
    status: row.status,
    source: row.source,
    fetchedAt: new Date(row.fetched_at),
    meta: row.meta,
    gameVersion: row.game_version,
    versionsBehind: row.versions_behind,
    headingPath: row.heading_path,
    snippet: row.snippet,
    score: row.score,
  }
}

type KnownVersion = { id: string; version: string }

function versionFilterId(
  versions: readonly KnownVersion[],
  wanted: string | undefined,
): string | null {
  if (wanted === undefined) return null
  const row = versions.find(known => known.version === wanted)
  if (row === undefined) {
    throw new UnknownGameVersionError(wanted, versions[0]?.version ?? null)
  }
  return row.id
}

export async function searchDocs(
  db: Db,
  { query, kind, gameVersion, limit }: SearchDocsParams,
): Promise<SearchDocsResult> {
  const versions = await db
    .select({ id: gameVersions.id, version: gameVersions.version })
    .from(gameVersions)
    .orderBy(desc(gameVersions.releasedAt))
  const newestGameVersion = versions[0]?.version ?? null
  const versionId = versionFilterId(versions, gameVersion)
  const terms = splitQuestion(query)
  if (terms.length === 0) return { results: [], newestGameVersion }
  const statement = searchStatement(
    buildQueries(terms),
    filtersOf(kind, versionId),
    limit,
  )
  const rows = await db
    .execute<HitRow>(statement)
    .then(result => result.rows)
    .catch((error: unknown) => {
      throw new SearchFailedError(error)
    })
  return { results: rows.map(toHit), newestGameVersion }
}
