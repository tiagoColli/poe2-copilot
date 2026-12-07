import { GameVersionLabelError } from '@poe2/core'
import { ReferenceDataError, runHealth } from '@poe2/db'
import { SourceSchemaError } from '@poe2/sources'
import { FinalJobError, type JobContext } from './define.ts'

export type DatasetFailure = { dataset: string; error: unknown }

/**
 * A failure a retry cannot fix: data that no longer matches its schema, a
 * label no rule reads, or input refused before the database. A
 * `ReferenceDataError` with a `cause` comes from a database step and may
 * pass on a retry.
 */
export function isFinalFailure(error: unknown): boolean {
  if (error instanceof SourceSchemaError) return true
  if (error instanceof GameVersionLabelError) return true
  return error instanceof ReferenceDataError && error.cause === undefined
}

/** The error a job ends with: final only when every failure is. */
export function failureFor(
  job: string,
  failures: readonly DatasetFailure[],
): Error {
  const message = `${job} failed for ${failures.map(failure => failure.dataset).join(', ')}`
  const cause = failures[0]?.error
  return failures.every(failure => isFinalFailure(failure.error))
    ? new FinalJobError(message, { cause })
    : new Error(message, { cause })
}

/** The raw hash of each dataset's last successful run of the job. */
export async function lastSuccessHashes(
  ctx: JobContext,
  { job, source }: { job: string; source: string },
): Promise<Map<string, string>> {
  const health = await runHealth(ctx.db, { now: new Date(), job, source })
  const hashes = new Map<string, string>()
  for (const { dataset, lastSuccess } of health) {
    if (dataset !== null && lastSuccess?.rawHash != null) {
      hashes.set(dataset, lastSuccess.rawHash)
    }
  }
  return hashes
}
