import { jobSettingsSchema, parseConfig, type JobSettings } from '@poe2/core'

/** What a handler sees when the worker passes no settings: the schema's defaults. */
export const DEFAULT_JOB_SETTINGS: Readonly<JobSettings> = Object.freeze(
  parseConfig(jobSettingsSchema, {}),
)
