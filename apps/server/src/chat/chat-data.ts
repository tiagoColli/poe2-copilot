import type { UserData } from '@poe2/db/chat'

/** What the conversation service and the streamed turn read and write of the user's data layer. */
export type ChatData = {
  conversations: Pick<
    UserData['conversations'],
    | 'create'
    | 'list'
    | 'get'
    | 'view'
    | 'rename'
    | 'delete'
    | 'setGeneratedTitle'
    | 'getCompaction'
    | 'saveCompaction'
  >
  messages: Pick<
    UserData['messages'],
    | 'append'
    | 'addSibling'
    | 'get'
    | 'getByClientId'
    | 'hasReply'
    | 'update'
    | 'readPath'
    | 'countUserMessagesSince'
  >
  toolCalls: Pick<UserData['toolCalls'], 'record'>
  pastedItems: Pick<UserData['pastedItems'], 'insertMany'>
  modelCalls: Pick<
    UserData['modelCalls'],
    'recorder' | 'spentSince' | 'lastChatPromptTokens'
  >
}
