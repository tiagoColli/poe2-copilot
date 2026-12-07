import {
  assertSha256Hex,
  defaultClock,
  readVerified,
  sha256Hex,
  type BlobBackend,
  type Clock,
  type RawLatest,
  type RawRegistry,
  type RawStore,
} from '@poe2/core'
import { and, desc, eq, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { rawObjects } from './schema/index.ts'

export const RAW_STORE_ALARM_BYTES = 5 * 1024 ** 3

const MAX_LABEL_LENGTH = 512
const MAX_CONTENT_TYPE_LENGTH = 255
const CONTROL = /\p{Cc}/u

function checkText(name: string, value: string, max: number): void {
  if (value === '') throw new Error(`raw store: ${name} must not be empty`)
  if (value.length > max) {
    throw new Error(
      `raw store: ${name} is longer than ${String(max)} characters`,
    )
  }
  if (CONTROL.test(value)) {
    throw new Error(`raw store: ${name} has a control character`)
  }
}

export type RawStoreOptions = {
  db: Db
  backend: BlobBackend
  registry: RawRegistry
  clock?: Pick<Clock, 'now'>
}

export type RawStoreUsage = {
  files: number
  bytes: number
  alarmBytes: number
  over: boolean
}

async function lastPut(
  db: Db,
  source: string,
  dataset: string,
): Promise<RawLatest | undefined> {
  const [last] = await db
    .select({ hash: rawObjects.hash, storedAt: rawObjects.storedAt })
    .from(rawObjects)
    .where(and(eq(rawObjects.source, source), eq(rawObjects.dataset, dataset)))
    .orderBy(desc(rawObjects.lastPutAt), desc(rawObjects.id))
    .limit(1)
  return last
}

export function createRawStore({
  db,
  backend,
  registry,
  clock = defaultClock,
}: RawStoreOptions): RawStore {
  return {
    async put(source, dataset, label, bytes, { contentType }) {
      registry.check(source, dataset)
      if (label !== null) checkText('label', label, MAX_LABEL_LENGTH)
      checkText('contentType', contentType, MAX_CONTENT_TYPE_LENGTH)
      const hash = sha256Hex(bytes)
      await backend.put(hash, bytes)
      const now = new Date(clock.now())
      const location = backend.location(hash)
      await db
        .insert(rawObjects)
        .values({
          hash,
          source,
          dataset,
          label,
          size: bytes.byteLength,
          contentType,
          storedAt: now,
          lastPutAt: now,
          location,
        })
        .onConflictDoUpdate({
          target: [
            rawObjects.hash,
            rawObjects.source,
            rawObjects.dataset,
            rawObjects.label,
          ],
          set: { lastPutAt: now, contentType, location },
        })
      return hash
    },

    get: hash => readVerified(backend, hash),

    async sameAsLast(source, dataset, hash) {
      assertSha256Hex(hash)
      const last = await lastPut(db, source, dataset)
      return last?.hash === hash
    },

    latest: (source, dataset) => lastPut(db, source, dataset),
  }
}

export async function rawStoreUsage(
  db: Db,
  alarmBytes: number = RAW_STORE_ALARM_BYTES,
): Promise<RawStoreUsage> {
  const result = await db.execute<{ files: string; bytes: string }>(
    sql`select count(*) as files, coalesce(sum(size), 0) as bytes
        from (select ${rawObjects.hash}, max(${rawObjects.size}) as size
              from ${rawObjects} group by ${rawObjects.hash}) as objects`,
  )
  const row = result.rows[0]
  const files = Number(row?.files ?? 0)
  const bytes = Number(row?.bytes ?? 0)
  return { files, bytes, alarmBytes, over: bytes >= alarmBytes }
}
