import { createHash } from 'node:crypto'
import { asc, eq, getTableColumns, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { findGameVersion } from './game-versions.ts'
import { ReferenceDataError } from './reference-error.ts'
import { chunk } from './reference.ts'
import { docChunks } from './schema/doc-chunks.ts'
import { docs, type DocKind, type DocStatus } from './schema/docs.ts'
import { splitMarkdown } from './split-markdown.ts'

export type { DocKind, DocStatus }

export class DocStoreError extends Error {
  override name = 'DocStoreError'
}

export type DocInput = {
  kind: DocKind
  source: string
  sourceKey: string
  title: string
  url?: string | null
  author?: string | null
  language?: string | null
  gameVersion?: string | null
  publishedAt?: Date | null
  fetchedAt: Date
  status?: DocStatus
  body?: string | null
  summary?: string | null
  meta?: Record<string, unknown>
}

function withoutSearch<T extends { search: unknown }>(
  columns: T,
): Omit<T, 'search'> {
  const copy: Partial<T> = { ...columns }
  delete copy.search
  return copy as Omit<T, 'search'>
}

const docColumns = withoutSearch(getTableColumns(docs))

export type Doc = Omit<typeof docs.$inferSelect, 'search'>

export type UpsertDocResult = {
  doc: Doc
  outcome: 'inserted' | 'updated' | 'unchanged'
  chunksWritten: number
}

const chunkBatchSize = 1000

export function normaliseLanguage(
  language: string | null | undefined,
): string | null {
  if (language == null || language.trim() === '') return null
  const primary = language.trim().split(/[-_]/)[0]?.toLowerCase() ?? ''
  if (!/^[a-z]{2,3}$/.test(primary)) {
    throw new DocStoreError(
      `language "${language}" is not a language code such as en, pt or pt-BR`,
    )
  }
  return primary
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, canonical((value as Record<string, unknown>)[key])]),
    )
  }
  return value
}

function hashContent(input: DocInput, language: string | null): string {
  const fields = [
    input.kind,
    input.title,
    input.url ?? null,
    input.author ?? null,
    language,
    input.gameVersion ?? null,
    input.publishedAt?.toISOString() ?? null,
    input.body ?? null,
    input.summary ?? null,
    canonical(JSON.parse(JSON.stringify(input.meta ?? {}))),
  ]
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

export function docContentHash(input: DocInput): string {
  return hashContent(input, normaliseLanguage(input.language))
}

type ChunkRow = { headingPath: string; text: string; language: string | null }

function chunksOf(input: DocInput, language: string | null): ChunkRow[] {
  return splitMarkdown(input.body ?? input.summary ?? '').map(section => ({
    ...section,
    language,
  }))
}

function sameChunks(a: readonly ChunkRow[], b: readonly ChunkRow[]): boolean {
  const tuples = (rows: readonly ChunkRow[]) =>
    JSON.stringify(rows.map(row => [row.headingPath, row.text, row.language]))
  return tuples(a) === tuples(b)
}

async function writeChunks(
  tx: Db,
  docId: string,
  rows: readonly ChunkRow[],
): Promise<void> {
  const numbered = rows.map((row, ordinal) => ({ ...row, docId, ordinal }))
  for (const part of chunk(numbered, chunkBatchSize)) {
    await tx.insert(docChunks).values(part)
  }
}

async function resolveGameVersion(
  tx: Db,
  version: string | null | undefined,
): Promise<string | null> {
  if (version == null) return null
  try {
    return (await findGameVersion(tx, version)).id
  } catch (error) {
    if (!(error instanceof ReferenceDataError)) throw error
    throw new DocStoreError(error.message, { cause: error })
  }
}

export async function upsertDoc(
  db: Db,
  input: DocInput,
): Promise<UpsertDocResult> {
  const language = normaliseLanguage(input.language)
  const contentHash = hashContent(input, language)
  const chunks = chunksOf(input, language)
  return db.transaction(async tx => {
    const content = {
      kind: input.kind,
      title: input.title,
      url: input.url ?? null,
      author: input.author ?? null,
      language,
      gameVersionId: await resolveGameVersion(tx, input.gameVersion),
      publishedAt: input.publishedAt ?? null,
      body: input.body ?? null,
      summary: input.summary ?? null,
      meta: input.meta ?? {},
      contentHash,
      fetchedAt: input.fetchedAt,
      status: input.status ?? 'unreviewed',
    }
    const [written] = await tx
      .insert(docs)
      .values({ source: input.source, sourceKey: input.sourceKey, ...content })
      .onConflictDoUpdate({
        target: [docs.source, docs.sourceKey],
        set: content,
        setWhere: sql`${docs.contentHash} is distinct from excluded.content_hash`,
      })
      .returning({
        ...docColumns,
        inserted: sql<boolean>`(xmax = 0)`,
      })

    if (written === undefined) {
      const [doc] = await tx
        .select(docColumns)
        .from(docs)
        .where(
          sql`${docs.source} = ${input.source} and ${docs.sourceKey} = ${input.sourceKey}`,
        )
      if (doc === undefined) {
        throw new DocStoreError(
          `doc ${input.source}/${input.sourceKey} vanished`,
        )
      }
      return { doc, outcome: 'unchanged', chunksWritten: 0 }
    }

    const { inserted, ...doc } = written
    if (inserted) {
      await writeChunks(tx, doc.id, chunks)
      return { doc, outcome: 'inserted', chunksWritten: chunks.length }
    }
    const stored = await tx
      .select({
        headingPath: docChunks.headingPath,
        text: docChunks.text,
        language: docChunks.language,
      })
      .from(docChunks)
      .where(eq(docChunks.docId, doc.id))
      .orderBy(asc(docChunks.ordinal))
    if (sameChunks(stored, chunks)) {
      return { doc, outcome: 'updated', chunksWritten: 0 }
    }
    await tx.delete(docChunks).where(eq(docChunks.docId, doc.id))
    await writeChunks(tx, doc.id, chunks)
    return { doc, outcome: 'updated', chunksWritten: chunks.length }
  })
}

export async function deleteMissingDocs(
  db: Db,
  source: string,
  keepKeys: readonly string[],
  { allowEmpty = false }: { allowEmpty?: boolean } = {},
): Promise<{ deleted: number }> {
  if (keepKeys.length === 0 && !allowEmpty) {
    throw new DocStoreError(
      `refusing to delete every doc of ${source} for an empty key list; pass { allowEmpty: true }`,
    )
  }
  const keys = [...new Set(keepKeys)]
  const result = await db
    .delete(docs)
    .where(
      sql`${docs.source} = ${source} and ${docs.sourceKey} not in (select unnest(${sql.param(keys)}::text[]))`,
    )
  return { deleted: result.rowCount ?? 0 }
}
