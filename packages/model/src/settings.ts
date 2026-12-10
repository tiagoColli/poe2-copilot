import type { Config } from '@poe2/core'
import type { Purpose } from './record-types.ts'

export type ModelConfig = Pick<
  Config,
  | 'OPENROUTER_API_KEY'
  | 'MODEL_CHAT'
  | 'MODEL_TITLE'
  | 'MODEL_SUMMARY'
  | 'MODEL_MEMORY'
  | 'MODEL_REASONING_EFFORT'
  | 'MODEL_MAX_OUTPUT_TOKENS'
>

export type ModelSettings = {
  models: Readonly<Record<Purpose, string>>
  effort: Config['MODEL_REASONING_EFFORT']
  maxOutputTokens: number
}

/** The settings every call uses, read once from config. */
export function modelSettings(config: Readonly<ModelConfig>): ModelSettings {
  return {
    models: {
      chat: config.MODEL_CHAT,
      title: config.MODEL_TITLE,
      summary: config.MODEL_SUMMARY,
      memory: config.MODEL_MEMORY,
    },
    effort: config.MODEL_REASONING_EFFORT,
    maxOutputTokens: config.MODEL_MAX_OUTPUT_TOKENS,
  }
}

/** A call may ask for fewer tokens than the setting, never more. */
export function outputLimit(
  setting: number,
  asked: number | undefined,
): number {
  return asked === undefined ? setting : Math.min(asked, setting)
}
