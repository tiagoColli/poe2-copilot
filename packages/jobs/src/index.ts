import { leaguesJob } from './leagues/job.ts'
import { createJobList } from './list.ts'
import { noop } from './noop.ts'
import { patchNotes } from './patch-notes/feed-job.ts'
import { purgeHttpCacheJob } from './purge-http-cache.ts'
import { purgeRunEventsJob } from './purge-run-events.ts'
import { refreshReference } from './refresh-reference.ts'
import { refreshTree } from './refresh-tree.ts'
import { trade2Reference } from './trade2-reference.ts'

export {
  defineJob,
  FinalJobError,
  type Job,
  type JobContext,
  type JobRuntime,
  type JobSender,
  type JobSendOptions,
  type ResolvedRetry,
  type RetryOptions,
} from './define.ts'
export {
  leaguesJob,
  runLeagueSync,
  type LeagueSyncSummary,
} from './leagues/job.ts'
export {
  createJobControl,
  type ControlBoss,
  type JobControl,
  type JobControlOptions,
  type RunStatusView,
  type StartResult,
} from './control.ts'
export { createJobList, type JobInfo, type JobList } from './list.ts'
export { noop } from './noop.ts'
export { patchNotes } from './patch-notes/feed-job.ts'
export { patchNotesPaste } from './patch-notes/paste-job.ts'
export { purgeHttpCacheJob } from './purge-http-cache.ts'
export { purgeRunEventsJob } from './purge-run-events.ts'
export { cliRunMeta } from './run-meta.ts'
export { refreshReference } from './refresh-reference.ts'
export { refreshTree } from './refresh-tree.ts'
export { trade2Reference } from './trade2-reference.ts'
export { type RunLog } from './run-log.ts'
export { runJobOnce, type RunJobOnceOptions } from './run.ts'
export {
  startJobRunner,
  type JobRunner,
  type JobRunnerOptions,
} from './runner.ts'
export { sendJob } from './send.ts'
export {
  MAX_RUN_KEY_LENGTH,
  planStart,
  type StartIssue,
  type StartRefusal,
  type StartScope,
} from './start-plan.ts'
export {
  START_LOCK_TIMEOUT_MS,
  StartRefused,
  startJob,
  type StartedRun,
} from './start.ts'

// Adding a job: one file in this folder and one entry in this list.
export const jobs = createJobList([
  noop,
  purgeRunEventsJob,
  purgeHttpCacheJob,
  refreshReference,
  refreshTree,
  patchNotes,
  leaguesJob,
  trade2Reference,
])
