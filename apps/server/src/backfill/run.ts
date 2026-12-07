import {
  HttpAuthError,
  RawObjectCorruptError,
  RawObjectMissingError,
  type Clock,
  type Env,
  type RawStore,
} from '@poe2/core'
import { errorText, type RawResponse } from '@poe2/sources'
import {
  EXCHANGE_TYPES,
  UNIQUE_TYPES,
  type BackfillSourceName,
} from '@poe2/sources/backfill'
import { datasetName, type DatasetKey } from './datasets.ts'
import { midnightPauseMs, sameUtcDay } from './pause.ts'
import { createTally, type ReportSummary, type Tally } from './report.ts'
import { childIds, readStored, type Child } from './stored.ts'

export type BackfillFetch = (
  source: BackfillSourceName,
  endpoint: string,
  params: Record<string, unknown>,
) => Promise<RawResponse>

export type BackfillLog = {
  info(fields: Record<string, unknown>, message: string): void
}

export type RunBackfillOptions = {
  fetch: BackfillFetch
  store: RawStore
  clock: Clock
  leagues: { ninja: readonly string[]; scout: readonly string[] }
  log: BackfillLog
  env: Env
}

export const MAX_FAILURES_IN_A_ROW = 20
export const MAX_DAILY_HISTORY_PAGES = 10
const KNOWN_SHOWN = 10
const PROGRESS_EVERY = 100
const STORE_STOP = 'stopped after a store failure'

type Overview = {
  source: BackfillSourceName
  league: string
  type: string
  open: number
  stored: number
  already: number
  failed: number
}

type Job = {
  source: BackfillSourceName
  key: DatasetKey
  params: Record<string, unknown>
  league: string
  type: string
  overview?: Overview
  page?: number
}

type JobOutcome =
  | { status: 'stored' | 'already'; value: unknown }
  | { status: 'failed'; reason: string }

class StoreFailure extends Error {
  constructor(cause: unknown) {
    super(`store failed: ${errorText(cause)}`, { cause })
  }
}

class Halted extends Error {}

class SourceStop extends Error {
  readonly recorded: boolean

  constructor(message: string, recorded = false) {
    super(message)
    this.recorded = recorded
  }
}

class Stop extends Error {
  readonly reason: string
  readonly putBack: Job | undefined

  constructor(reason: string, putBack: Job | undefined) {
    super(reason)
    this.reason = reason
    this.putBack = putBack
  }
}

type Step = {
  dataset: string
  outcome: JobOutcome
  next: Child[]
  withoutId: number
}

const failed = (reason: string): JobOutcome => ({ status: 'failed', reason })

function followUp(job: Job, outcome: JobOutcome): Omit<Step, 'dataset'> {
  if (outcome.status === 'failed') return { outcome, next: [], withoutId: 0 }
  const { key } = job
  const children = childIds(
    job.source,
    key.kind,
    outcome.value,
    key.kind === 'daily-history' ? key.before : undefined,
  )
  if (!children.ok) {
    return { outcome: failed(children.reason), next: [], withoutId: 0 }
  }
  const { ids, withoutId } = children
  if (
    key.kind === 'daily-history' &&
    ids.length > 0 &&
    (job.page ?? 1) >= MAX_DAILY_HISTORY_PAGES
  ) {
    return {
      outcome: failed(`more than ${String(MAX_DAILY_HISTORY_PAGES)} pages`),
      next: [],
      withoutId,
    }
  }
  return { outcome, next: ids, withoutId }
}

async function storeCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    throw new StoreFailure(error)
  }
}

function listed(names: readonly string[]): string {
  const shown = names.slice(0, KNOWN_SHOWN).join(', ')
  const rest = names.length - KNOWN_SHOWN
  return rest > 0 ? `${shown} and ${String(rest)} more` : shown
}

function keyLabel(key: DatasetKey): string {
  return Object.values(key).map(String).join(':')
}

function leaguesJob(source: BackfillSourceName): Job {
  return {
    source,
    key: { kind: 'leagues' },
    params: {},
    league: '-',
    type: 'leagues',
  }
}

function firstJobs(source: BackfillSourceName, league: string): Job[] {
  if (source === 'poe2scout') {
    return [
      {
        source,
        key: { kind: 'items', league },
        params: { league },
        league,
        type: 'items',
      },
    ]
  }
  return [
    ...EXCHANGE_TYPES.map((type): Job => ({
      source,
      key: { kind: 'exchange-overview', league, type },
      params: { league, type },
      league,
      type,
    })),
    ...UNIQUE_TYPES.map((type): Job => ({
      source,
      key: { kind: 'unique-overview', league, type },
      params: { league, type },
      league,
      type,
    })),
  ]
}

function childJob(job: Job, child: Child, overview: Overview): Job {
  const { source, league, type, key } = job
  switch (key.kind) {
    case 'exchange-overview':
    case 'unique-overview': {
      const kind =
        key.kind === 'exchange-overview' ? 'exchange-details' : 'unique-history'
      return {
        source,
        key: { kind, league, type, id: child.id },
        params: { league, type, id: child.id },
        league,
        type,
        overview,
      }
    }
    case 'items': {
      const category = child.category ?? '-'
      const itemId = Number(child.id)
      return {
        source,
        key: { kind: 'daily-history', league, category, itemId },
        params: { league, itemId },
        league,
        type: category,
        overview,
      }
    }
    case 'daily-history':
      return {
        ...job,
        key: { ...key, before: child.id },
        params: { ...job.params, endDate: child.id },
        overview,
        page: (job.page ?? 1) + 1,
      }
    default:
      throw new Error(`backfill: ${key.kind} has no children`)
  }
}

/**
 * Fetches and stores the history of the given leagues, one request at a time
 * per source with both sources side by side, skipping every dataset already
 * stored with an answer that parses.
 */
export async function runBackfill({
  fetch,
  store,
  clock,
  leagues,
  log,
  env,
}: RunBackfillOptions): Promise<ReportSummary> {
  const tally: Tally = createTally(env)
  let halted = false

  async function stored(
    job: Job,
    dataset: string,
  ): Promise<JobOutcome | undefined> {
    const latest = await storeCall(() => store.latest(job.source, dataset))
    if (latest === undefined) return undefined
    let bytes: Buffer
    try {
      bytes = await store.get(latest.hash)
    } catch (error) {
      if (
        error instanceof RawObjectMissingError ||
        error instanceof RawObjectCorruptError
      ) {
        return undefined
      }
      throw new StoreFailure(error)
    }
    const read = readStored(job.source, job.key.kind, bytes)
    return read.ok ? { status: 'already', value: read.value } : undefined
  }

  async function fetched(job: Job, dataset: string): Promise<JobOutcome> {
    const { source, key } = job
    if (key.kind === 'unique-history') {
      const wait = midnightPauseMs(clock.now())
      if (wait > 0) await clock.sleep(wait)
    }
    if (halted) throw new Halted()
    let response: RawResponse
    try {
      response = await fetch(source, key.kind, job.params)
    } catch (error) {
      if (error instanceof HttpAuthError) {
        throw new SourceStop(errorText(error))
      }
      return { status: 'failed', reason: errorText(error) }
    }
    if (response.statusCode !== 200) {
      return {
        status: 'failed',
        reason: `HTTP ${String(response.statusCode)}`,
      }
    }
    const now = clock.now()
    if (key.kind === 'unique-history' && !sameUtcDay(response.fetchedAt, now)) {
      const age = Math.round((now - response.fetchedAt.getTime()) / 1000)
      return {
        status: 'failed',
        reason: `built before 00:00 UTC (Age ${String(age)} s)`,
      }
    }
    await storeCall(() =>
      store.put(source, dataset, null, response.body, {
        contentType: response.contentType,
      }),
    )
    const read = readStored(source, key.kind, response.body)
    return read.ok
      ? { status: 'stored', value: read.value }
      : { status: 'failed', reason: read.reason }
  }

  async function obtain(job: Job, dataset: string): Promise<JobOutcome> {
    if (halted) throw new Halted()
    return (await stored(job, dataset)) ?? (await fetched(job, dataset))
  }

  function record(job: Job, dataset: string, outcome: JobOutcome): void {
    const item = {
      source: job.source,
      league: job.league,
      type: job.type,
      dataset,
    }
    if (outcome.status === 'failed') {
      tally.record(item, 'failed', outcome.reason)
    } else {
      tally.record(item, outcome.status)
    }
  }

  /**
   * The one stop decision: records the failing job unless it is already
   * recorded or another source's store failure halted the run first, and
   * says whether the job goes back as not attempted.
   */
  function stopped(error: unknown, job: Job, dataset: string): Stop {
    const firstStoreFailure = error instanceof StoreFailure && !halted
    if (error instanceof StoreFailure) halted = true
    if (firstStoreFailure) {
      record(job, dataset, failed(error.message))
      return new Stop(STORE_STOP, undefined)
    }
    if (error instanceof StoreFailure || error instanceof Halted) {
      return new Stop(STORE_STOP, job)
    }
    if (error instanceof SourceStop) {
      if (!error.recorded) record(job, dataset, failed(error.message))
      return new Stop(errorText(error), undefined)
    }
    return new Stop(errorText(error), job)
  }

  async function leagueNames(
    source: BackfillSourceName,
    wanted: readonly string[],
  ): Promise<string[]> {
    const job = leaguesJob(source)
    const dataset = datasetName(job.key)
    try {
      let outcome = await obtain(job, dataset)
      let known = namesOf(source, outcome)
      if (
        outcome.status === 'already' &&
        wanted.some(n => !known.includes(n))
      ) {
        outcome = await fetched(job, dataset)
        known = namesOf(source, outcome)
      }
      record(job, dataset, outcome)
      if (outcome.status === 'failed') {
        throw new SourceStop(`leagues list: ${outcome.reason}`, true)
      }
      const missing = wanted.filter(name => !known.includes(name))
      if (missing.length > 0) {
        throw new SourceStop(
          `${missing.map(name => JSON.stringify(name)).join(', ')} not in the leagues list (known: ${listed(known)})`,
          true,
        )
      }
      return [...wanted]
    } catch (error) {
      throw stopped(error, job, dataset)
    }
  }

  function namesOf(source: BackfillSourceName, outcome: JobOutcome): string[] {
    if (outcome.status === 'failed') return []
    const children = childIds(source, 'leagues', outcome.value)
    return children.ok ? children.ids.map(({ id }) => id) : []
  }

  async function processJob(job: Job): Promise<Step> {
    let dataset: string
    try {
      dataset = datasetName(job.key)
    } catch (error) {
      return {
        dataset: keyLabel(job.key),
        outcome: failed(errorText(error)),
        next: [],
        withoutId: 0,
      }
    }
    let outcome: JobOutcome
    try {
      outcome = await obtain(job, dataset)
    } catch (error) {
      throw stopped(error, job, dataset)
    }
    return { dataset, ...followUp(job, outcome) }
  }

  async function pipeline(
    source: BackfillSourceName,
    wanted: readonly string[],
  ): Promise<void> {
    if (wanted.length === 0) return
    const queue: Job[] = []
    let done = 0
    let failures = 0
    let inARow = 0

    const finish = (job: Job, status: JobOutcome['status']) => {
      done += 1
      if (status === 'failed') {
        failures += 1
        inARow += 1
      } else {
        inARow = 0
      }
      if (done % PROGRESS_EVERY === 0) {
        log.info({ source, items: done, failures }, 'backfill progress')
      }
      const { overview } = job
      if (overview === undefined) return
      overview[status] += 1
      overview.open -= 1
      if (overview.open === 0) {
        const { league, type, stored, already, failed } = overview
        log.info(
          { source, league, type, stored, already, failed },
          'backfill overview done',
        )
      }
    }

    const enqueue = (job: Job, next: Child[]) => {
      if (next.length === 0) return
      const overview: Overview = job.overview ?? {
        source,
        league: job.league,
        type: job.type,
        open: 0,
        stored: 0,
        already: 0,
        failed: 0,
      }
      overview.open += next.length
      queue.unshift(...next.map(child => childJob(job, child, overview)))
    }

    try {
      const names = await leagueNames(source, wanted)
      queue.push(...names.flatMap(league => firstJobs(source, league)))
      for (let job = queue.shift(); job !== undefined; job = queue.shift()) {
        const { dataset, outcome, next, withoutId } = await processJob(job)
        record(job, dataset, outcome)
        enqueue(job, next)
        if (withoutId > 0) {
          tally.warn(
            `${source} ${dataset}: ${String(withoutId)} items without detailsId`,
          )
        }
        finish(job, outcome.status)
        if (inARow >= MAX_FAILURES_IN_A_ROW) {
          throw new Stop(
            `${String(MAX_FAILURES_IN_A_ROW)} failures in a row`,
            undefined,
          )
        }
      }
    } catch (error) {
      const stop =
        error instanceof Stop ? error : new Stop(errorText(error), undefined)
      if (stop.putBack !== undefined) queue.unshift(stop.putBack)
      tally.stop(source, stop.reason)
      for (const job of queue) {
        tally.record(
          { source, league: job.league, type: job.type, dataset: '-' },
          'not attempted',
        )
      }
    }
  }

  await Promise.allSettled([
    pipeline('poe-ninja', leagues.ninja),
    pipeline('poe2scout', leagues.scout),
  ])
  return tally.summary()
}
