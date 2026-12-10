import { summaryMessages, type StoredCompaction } from '@poe2/model'
import type { ModelMessage, ToolSet, UIMessage } from 'ai'
import { modelHistory } from '../history.ts'
import { originsByCallId, stubOldToolResults } from './stub.ts'

export const SUMMARY_PREFIX = 'Summary of the earlier conversation:'

export type PrepareHistoryInput = {
  /** The stored path up to and including the new user message. */
  path: readonly UIMessage[]
  compaction: Pick<StoredCompaction, 'summary' | 'boundaryId'> | undefined
  keepTurns: number
  step: number
  tools?: ToolSet
}

/**
 * What the model is sent, built from the stored path without changing it: the
 * summary in place of the messages up to a valid boundary, and old sourced
 * tool results as stubs. The user's screen reads the stored path, never this.
 */
export async function prepareHistory({
  path,
  compaction,
  keepTurns,
  step,
  tools,
}: PrepareHistoryInput): Promise<ModelMessage[]> {
  const { summary, messages } = summaryMessages(path, compaction)
  const foldedTurns = path
    .slice(0, path.length - messages.length)
    .filter(m => m.role === 'user').length
  const model = await modelHistory(messages, tools ? { tools } : {})
  const stubbed = stubOldToolResults(model, {
    keepTurns,
    step,
    origins: originsByCallId(messages),
    turnOffset: foldedTurns,
  })
  return summary === undefined
    ? stubbed
    : [{ role: 'user', content: `${SUMMARY_PREFIX}\n${summary}` }, ...stubbed]
}
