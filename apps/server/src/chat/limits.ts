import { ConfigError, type Config } from '@poe2/core'
import type { TimeoutClass } from '@poe2/tools'

export type ChatLimits = {
  /** Model calls that may ask for tools before the answer with tools off. */
  toolRounds: number
  /** Model calls in a turn, retries included. */
  modelCalls: number
  toolConcurrency: number
  toolTimeoutMs: Record<TimeoutClass, number>
  /** Longest a model call may stay silent. */
  modelCallTimeoutMs: number
  turnTimeoutMs: number
  /** Times the same call may run in a turn. */
  toolAttempts: number
  /** Failures after which the next call answers with tools off. */
  toolFailures: number
}

export type ChatLimitsConfig = Pick<
  Config,
  | 'CHAT_TOOL_ROUNDS'
  | 'CHAT_MODEL_CALLS'
  | 'CHAT_TOOL_CONCURRENCY'
  | 'CHAT_TOOL_SHORT_TIMEOUT_MS'
  | 'CHAT_TOOL_LONG_TIMEOUT_MS'
  | 'CHAT_MODEL_CALL_TIMEOUT_MS'
  | 'CHAT_TURN_TIMEOUT_MS'
  | 'CHAT_TOOL_ATTEMPTS'
  | 'CHAT_TOOL_FAILURES'
>

/** The chat's limits from config; refuses a set that leaves no call for the final answer. */
export function chatLimits(config: Readonly<ChatLimitsConfig>): ChatLimits {
  if (config.CHAT_MODEL_CALLS <= config.CHAT_TOOL_ROUNDS) {
    throw new ConfigError(
      `CHAT_MODEL_CALLS (${String(config.CHAT_MODEL_CALLS)}) must be above CHAT_TOOL_ROUNDS (${String(config.CHAT_TOOL_ROUNDS)}): the answer after the last tool round needs a call`,
    )
  }
  return {
    toolRounds: config.CHAT_TOOL_ROUNDS,
    modelCalls: config.CHAT_MODEL_CALLS,
    toolConcurrency: config.CHAT_TOOL_CONCURRENCY,
    toolTimeoutMs: {
      short: config.CHAT_TOOL_SHORT_TIMEOUT_MS,
      long: config.CHAT_TOOL_LONG_TIMEOUT_MS,
    },
    modelCallTimeoutMs: config.CHAT_MODEL_CALL_TIMEOUT_MS,
    turnTimeoutMs: config.CHAT_TURN_TIMEOUT_MS,
    toolAttempts: config.CHAT_TOOL_ATTEMPTS,
    toolFailures: config.CHAT_TOOL_FAILURES,
  }
}
