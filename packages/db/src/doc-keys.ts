import { and, eq, inArray } from 'drizzle-orm'
import type { Db } from './client.ts'
import { chunk } from './reference.ts'
import { docs } from './schema/docs.ts'

export type StoredDocKey = {
  sourceKey: string
  meta: Record<string, unknown>
}

const KEYS_PER_QUERY = 10_000

/** The stored docs of `source` whose key is in `keys`, with their `meta`. */
export async function findDocsByKeys(
  db: Db,
  source: string,
  keys: readonly string[],
): Promise<StoredDocKey[]> {
  const unique = [...new Set(keys)]
  const found: StoredDocKey[] = []
  for (const part of chunk(unique, KEYS_PER_QUERY)) {
    const rows = await db
      .select({ sourceKey: docs.sourceKey, meta: docs.meta })
      .from(docs)
      .where(and(eq(docs.source, source), inArray(docs.sourceKey, part)))
    found.push(...rows)
  }
  return found
}
