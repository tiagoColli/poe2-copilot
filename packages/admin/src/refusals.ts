import type { StartRefusal } from '@poe2/jobs'

/** A start the panel refuses: the job layer's refusals, and a job that only its form may start. */
export type AdminRefusal = {
  refused: StartRefusal['refused'] | 'form_only'
  message: string
  issues?: StartRefusal['issues']
}

export const REFUSAL_STATUS: Record<AdminRefusal['refused'], number> = {
  unknown_job: 404,
  not_on_demand: 409,
  form_only: 409,
  invalid_params: 400,
  bad_run_key: 422,
  queue_missing: 409,
  busy: 409,
}

export function refusalStatus(refused: AdminRefusal['refused']): number {
  return REFUSAL_STATUS[refused]
}
