import { jobRunStatusOutput, listJobsOutput, runJobOutput } from '@poe2/shapes'
import type { RunView } from '@poe2/db'
import type { StartIssue } from '@poe2/jobs'
import { z } from 'zod'
import { defineTool, requireJobs, ToolError } from './define.ts'

export const STATUS_EVENT_LIMIT = 50

function counts(run: RunView) {
  return {
    fetched: run.fetched,
    upserted: run.upserted,
    deleted: run.deleted,
    skipped: run.skipped,
  }
}

function issueText(issues: readonly StartIssue[]): string {
  return issues
    .map(issue => {
      const path = issue.path.map(String).join('.')
      return path === '' ? issue.message : `${path}: ${issue.message}`
    })
    .join('; ')
}

export const listJobs = defineTool({
  name: 'list_jobs',
  description:
    'Lists the jobs that can be started from chat, with what each does and its params as JSON Schema.',
  input: z.object({}),
  offeredIn: ['mcp'],
  role: 'admin',
  output: listJobsOutput,
  handler: (_input, ctx) => ({
    jobs: requireJobs(ctx)
      .list()
      .map(({ name, description, params }) => ({ name, description, params })),
  }),
})

export const runJob = defineTool({
  name: 'run_job',
  description:
    'Starts a job from list_jobs and answers its run id at once. A job already queued or running for the same input answers that run (started: false). Check progress with job_run_status.',
  input: z.object({
    job: z.string().min(1).max(100),
    params: z.record(z.string(), z.unknown()).optional(),
  }),
  offeredIn: ['mcp'],
  role: 'admin',
  output: runJobOutput,
  handler: async ({ job, params }, ctx) => {
    const result = await requireJobs(ctx).start(job, params ?? {}, null)
    if ('refused' in result) {
      throw new ToolError(
        result.refused === 'invalid_params' && result.issues !== undefined
          ? `Invalid params: ${issueText(result.issues)}`
          : result.message,
      )
    }
    return { runId: result.runId, started: result.started }
  },
})

export const jobRunStatus = defineTool({
  name: 'job_run_status',
  description: `Shows a job run: status, counts, error, its last ${String(STATUS_EVENT_LIMIT)} events and its dataset runs.`,
  input: z.object({ runId: z.uuid() }),
  offeredIn: ['mcp'],
  role: 'admin',
  output: jobRunStatusOutput,
  handler: async ({ runId }, ctx) => {
    const found = await requireJobs(ctx).status(runId, {
      eventLimit: STATUS_EVENT_LIMIT,
    })
    if (found === undefined) throw new ToolError(`no run ${runId}`)
    const { run, events, eventCount, children, waitingForWorker } = found
    return {
      status: run.status,
      trigger: run.trigger,
      startedBy: run.startedBy,
      attempt: run.attempt,
      startedAt: run.startedAt.toISOString(),
      finishedAt: run.finishedAt?.toISOString() ?? null,
      counts: counts(run),
      error: run.error,
      waitingForWorker,
      events: events.slice(-STATUS_EVENT_LIMIT).map(event => ({
        time: event.time.toISOString(),
        level: event.level,
        step: event.step,
        message: event.message,
      })),
      eventCount,
      children: children.map(child => ({
        dataset: child.dataset,
        status: child.status,
        attempt: child.attempt,
        counts: counts(child),
        error: child.error,
      })),
    }
  },
})
