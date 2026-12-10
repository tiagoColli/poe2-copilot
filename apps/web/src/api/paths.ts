export const paths = {
  conversations: '/api/conversations',
  conversation: (id: string) => `/api/conversations/${id}`,
  edit: (id: string, messageId: string) =>
    `/api/conversations/${id}/messages/${messageId}/edit`,
  regenerate: (id: string, messageId: string) =>
    `/api/conversations/${id}/messages/${messageId}/regenerate`,
  chat: '/api/chat',
  stop: (id: string) => `/api/chat/${id}/stop`,
  signIn: '/sign-in',
} as const
