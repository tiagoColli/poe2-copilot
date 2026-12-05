import { createJobList } from './list.ts'
import { noop } from './noop.ts'

export {
  defineJob,
  type Job,
  type JobContext,
  type JobRuntime,
  type ResolvedRetry,
  type RetryOptions,
} from './define.ts'
export { createJobList, type JobList } from './list.ts'
export { noop } from './noop.ts'
export {
  startJobRunner,
  type JobRunner,
  type JobRunnerOptions,
} from './runner.ts'
export { sendJob } from './send.ts'

// Adding a job: one file in this folder and one entry in this list.
export const jobs = createJobList([noop])
