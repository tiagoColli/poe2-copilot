import { modelTextOfPart } from '@poe2/shapes'
import {
  convertToModelMessages,
  type ModelMessage,
  type ToolSet,
  type UIMessage,
} from 'ai'

type ConvertOptions = NonNullable<Parameters<typeof convertToModelMessages>[1]>

export type HistoryOptions = {
  tools?: ToolSet
}

/** The only converter of a `data-*` part to model text: a pasted item reads as its id and summary. */
export const convertDataPart: NonNullable<
  ConvertOptions['convertDataPart']
> = part => {
  const text = modelTextOfPart(part)
  return text === undefined ? undefined : { type: 'text', text }
}

/** A stored turn error is for the screen, never for the model. */
function withoutTurnErrors(message: Omit<UIMessage, 'id'>) {
  return {
    ...message,
    parts: message.parts.filter(part => part.type !== 'data-turn-error'),
  }
}

/**
 * The one converter from stored messages to what the model is given. Errors
 * stored on an answer, and tool calls that never got a result (a stopped or
 * cut turn), are left out, so the next message always gets an answer; an
 * answer left with nothing is omitted.
 */
export function modelHistory(
  path: readonly Omit<UIMessage, 'id'>[],
  { tools }: HistoryOptions = {},
): Promise<ModelMessage[]> {
  return convertToModelMessages(path.map(withoutTurnErrors), {
    ignoreIncompleteToolCalls: true,
    convertDataPart,
    ...(tools && { tools }),
  })
}
