import type { Transcript } from '../transcript.ts'

const NOT_DATA = new Set(['load_skill'])

/** The model asked a question instead of answering: no data tool was called and the answer holds a question. */
export function asksInsteadOfAnswering(
  transcript: Pick<Transcript, 'answer' | 'toolCalls'>,
): boolean {
  const dataCalls = transcript.toolCalls.filter(
    call => !NOT_DATA.has(call.name),
  )
  return dataCalls.length === 0 && transcript.answer.includes('?')
}
