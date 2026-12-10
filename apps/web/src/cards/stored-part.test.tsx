import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'
import { ConversationScreen } from '../chat/conversation-screen'
import { createQueryClient } from '../lib/query-client'
import {
  ASSISTANT_MSG,
  controlledStream,
  createMockApi,
  ID,
  readBody,
  textPart,
  USER_MSG,
} from '../test-msw'
import { fixtures } from './fixtures'

const server = createMockApi()

function screenOf() {
  return render(
    <QueryClientProvider client={createQueryClient({ retry: false })}>
      <ConversationScreen conversationId={ID} onNewChat={() => undefined} />
    </QueryClientProvider>,
  )
}

const toolPart = {
  type: 'tool-league_state',
  toolCallId: 'c1',
  state: 'output-available',
  input: {},
  output: fixtures['league_state'],
}

describe('a stored tool part', () => {
  test('draws the same card as the live part', async () => {
    server.use(
      http.get(`/api/conversations/${ID}`, () =>
        HttpResponse.json(
          readBody([
            { id: USER_MSG, role: 'user', parts: [textPart('league?')] },
            {
              id: ASSISTANT_MSG,
              role: 'assistant',
              parts: [toolPart, textPart('Day 12.')],
            },
          ]),
        ),
      ),
    )
    const stored = screenOf()
    const storedCard = await screen.findByTestId('league-state-card')
    const storedHtml = storedCard.innerHTML
    stored.unmount()

    const live = controlledStream()
    server.use(
      http.get(`/api/conversations/${ID}`, () =>
        HttpResponse.json(readBody([])),
      ),
      http.post('/api/chat', () => live.response()),
    )
    screenOf()
    await userEvent.type(
      await screen.findByLabelText('Message'),
      'league?{Enter}',
    )
    live.push({ type: 'start', messageId: ASSISTANT_MSG })
    live.push({
      type: 'tool-input-available',
      toolCallId: 'c1',
      toolName: 'league_state',
      input: {},
    })
    live.push({
      type: 'tool-output-available',
      toolCallId: 'c1',
      output: fixtures['league_state'],
    })
    await waitFor(() => {
      expect(screen.getByTestId('league-state-card').innerHTML).toBe(storedHtml)
    })
    live.push({ type: 'finish' })
    live.close()
  })

  test('an old stored part whose shape changed still renders', async () => {
    server.use(
      http.get(`/api/conversations/${ID}`, () =>
        HttpResponse.json(
          readBody([
            {
              id: ASSISTANT_MSG,
              role: 'assistant',
              parts: [{ ...toolPart, output: { league: 'Old shape' } }],
            },
          ]),
        ),
      ),
    )
    screenOf()
    expect(await screen.findByTestId('generic-card')).toBeInTheDocument()
    expect(screen.getByText(/no longer matches/i)).toBeInTheDocument()
  })
})
