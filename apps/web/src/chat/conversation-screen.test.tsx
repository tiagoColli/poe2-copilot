import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createQueryClient } from '../lib/query-client'
import {
  answerResponse,
  ASSISTANT_MSG,
  controlledStream,
  conversationItem,
  ID,
  readBody,
  textPart,
  createMockApi,
  USER_MSG,
} from '../test-msw'
import { POLL_MAX_MS, POLL_MS } from './chat-settings'
import {
  ConversationScreen,
  type ConversationScreenProps,
} from './conversation-screen'

const server = createMockApi()

function screenOf(
  props: Partial<ConversationScreenProps> = {},
  strict = false,
) {
  const client = createQueryClient({ retry: false })
  const tree = (
    <QueryClientProvider client={client}>
      <ConversationScreen
        conversationId={ID}
        onNewChat={() => undefined}
        {...props}
      />
    </QueryClientProvider>
  )
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree)
}

const pair = [
  { id: USER_MSG, role: 'user' as const, parts: [textPart('hello')] },
  {
    id: ASSISTANT_MSG,
    role: 'assistant' as const,
    parts: [textPart('hi there')],
  },
]

function serveRead(body: () => unknown) {
  server.use(
    http.get(`/api/conversations/${ID}`, () =>
      HttpResponse.json(body() as never),
    ),
  )
}

describe('the conversation screen', () => {
  test('opens a conversation and shows its messages', async () => {
    serveRead(() => readBody(pair))
    screenOf()
    expect(await screen.findByText('hi there')).toBeInTheDocument()
    expect(screen.getByText('hello')).toBeInTheDocument()
  })

  test('shows the answer as it streams', async () => {
    serveRead(() => readBody([]))
    const live = controlledStream()
    const bodies: unknown[] = []
    server.use(
      http.post('/api/chat', async ({ request }) => {
        bodies.push(await request.json())
        return live.response()
      }),
    )
    screenOf()
    const box = await screen.findByLabelText('Message')
    await userEvent.type(box, 'tell me{Enter}')
    live.push({ type: 'start', messageId: ASSISTANT_MSG })
    live.push({ type: 'text-start', id: 't' })
    live.push({ type: 'text-delta', id: 't', delta: 'Hel' })
    expect(await screen.findByText('Hel')).toBeInTheDocument()
    live.push({ type: 'text-delta', id: 't', delta: 'lo' })
    expect(await screen.findByText('Hello')).toBeInTheDocument()
    live.push({ type: 'text-end', id: 't' })
    live.push({ type: 'finish' })
    live.close()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
    })
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({
      conversationId: ID,
      message: { text: 'tell me' },
    })
  })

  test('shows a tool call while it runs, then done, then failed', async () => {
    serveRead(() => readBody([]))
    const live = controlledStream()
    server.use(http.post('/api/chat', () => live.response()))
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
    const row = await screen.findByTestId('tool-call')
    expect(row).toHaveAttribute('data-state', 'running')
    live.push({
      type: 'tool-output-available',
      toolCallId: 'c1',
      output: { ok: true },
    })
    await waitFor(() => {
      expect(screen.getByTestId('tool-call')).toHaveAttribute(
        'data-state',
        'done',
      )
    })
    live.push({
      type: 'tool-input-available',
      toolCallId: 'c2',
      toolName: 'kb_search',
      input: {},
    })
    live.push({
      type: 'tool-output-error',
      toolCallId: 'c2',
      errorText: 'Unknown league',
    })
    await waitFor(() => {
      expect(screen.getAllByTestId('tool-call')[1]).toHaveAttribute(
        'data-state',
        'failed',
      )
    })
    expect(screen.getByText('Unknown league')).toBeInTheDocument()
    live.push({ type: 'finish' })
    live.close()
  })

  test('stop calls the stop route and aborts the stream, once, and the saved message replaces the live one', async () => {
    let reads = 0
    serveRead(() =>
      ++reads < 2
        ? readBody([])
        : readBody([
            { id: USER_MSG, role: 'user', parts: [textPart('go')] },
            {
              id: ASSISTANT_MSG,
              role: 'assistant',
              status: 'stopped',
              parts: [textPart('Saved part')],
            },
          ]),
    )
    const live = controlledStream()
    let aborted = false
    const stops: unknown[] = []
    server.use(
      http.post('/api/chat', ({ request }) => {
        request.signal.addEventListener('abort', () => {
          aborted = true
        })
        return live.response()
      }),
      http.post(`/api/chat/${ID}/stop`, async ({ request }) => {
        stops.push(await request.json())
        return HttpResponse.json({ stopped: true })
      }),
    )
    screenOf()
    await userEvent.type(await screen.findByLabelText('Message'), 'go{Enter}')
    live.push({ type: 'start', messageId: ASSISTANT_MSG })
    live.push({ type: 'text-start', id: 't' })
    live.push({ type: 'text-delta', id: 't', delta: 'Live' })
    const stop = await screen.findByRole('button', { name: 'Stop' })
    await userEvent.dblClick(stop)
    await waitFor(() => {
      expect(screen.getByText('Saved part')).toBeInTheDocument()
    })
    expect(stops).toHaveLength(1)
    await waitFor(() => {
      expect(aborted).toBe(true)
    })
    expect(screen.getByTestId('status-marker')).toHaveTextContent('Stopped')
  })

  test('a failing stop request shows an inline error and the composer stays usable', async () => {
    serveRead(() => readBody([]))
    const live = controlledStream()
    server.use(
      http.post('/api/chat', () => live.response()),
      http.post(`/api/chat/${ID}/stop`, () =>
        HttpResponse.json({ error: 'internal' }, { status: 500 }),
      ),
    )
    screenOf()
    await userEvent.type(await screen.findByLabelText('Message'), 'go{Enter}')
    live.push({ type: 'start', messageId: ASSISTANT_MSG })
    await userEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    expect(await screen.findByText(/could not stop/i)).toBeInTheDocument()
    expect(screen.getByLabelText('Message')).toBeEnabled()
  })

  test('a send refused before any part shows the reason, clipped, and keeps the text', async () => {
    serveRead(() => readBody([]))
    server.use(
      http.post('/api/chat', () =>
        HttpResponse.json(
          {
            error: 'spend_cap',
            message: `Spend cap reached ${'x'.repeat(500)}`,
          },
          { status: 429 },
        ),
      ),
    )
    screenOf()
    await userEvent.type(
      await screen.findByLabelText('Message'),
      'hello{Enter}',
    )
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/^Spend cap reached/)
    expect(alert.textContent.length).toBeLessThanOrEqual(301)
    await waitFor(() => {
      expect(screen.getByLabelText('Message')).toHaveValue('hello')
    })
  })

  describe('a reload in the middle of an answer', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    const streaming = () =>
      readBody([
        pair[0] as never,
        {
          id: ASSISTANT_MSG,
          role: 'assistant',
          status: 'streaming',
          parts: [textPart('partial')],
        },
      ])

    test('polls until the saved answer is complete', async () => {
      let done = false
      serveRead(() =>
        done
          ? readBody([
              pair[0] as never,
              {
                id: ASSISTANT_MSG,
                role: 'assistant',
                parts: [textPart('whole answer')],
              },
            ])
          : streaming(),
      )
      screenOf()
      expect(await screen.findByText('partial')).toBeInTheDocument()
      expect(screen.getByTestId('status-marker')).toHaveTextContent('Answering')
      done = true
      await vi.advanceTimersByTimeAsync(POLL_MS + 100)
      expect(await screen.findByText('whole answer')).toBeInTheDocument()
      expect(screen.queryByTestId('status-marker')).toBeNull()
    })

    test('stops polling after the ceiling and says so', async () => {
      let reads = 0
      serveRead(() => {
        reads += 1
        return streaming()
      })
      screenOf()
      await screen.findByText('partial')
      await vi.advanceTimersByTimeAsync(POLL_MAX_MS + POLL_MS)
      expect(
        await screen.findByText(/taking longer than expected/i),
      ).toBeInTheDocument()
      const after = reads
      await vi.advanceTimersByTimeAsync(POLL_MS * 5)
      expect(reads).toBe(after)
    })
  })

  test.each([
    ['interrupted', 'Interrupted'],
    ['stopped', 'Stopped'],
    ['error', 'failed'],
  ])(
    'shows the %s marker and leaves the composer enabled',
    async (status, label) => {
      serveRead(() =>
        readBody([
          pair[0] as never,
          {
            id: ASSISTANT_MSG,
            role: 'assistant',
            status,
            parts: [
              textPart('part'),
              {
                type: 'data-turn-error',
                data: { code: 'x', message: 'the model fell over' },
              },
            ],
          },
        ]),
      )
      screenOf()
      expect(await screen.findByTestId('status-marker')).toHaveTextContent(
        new RegExp(label),
      )
      expect(screen.getByLabelText('Message')).toBeEnabled()
      if (status === 'error')
        expect(screen.getByText('the model fell over')).toBeInTheDocument()
    },
  )

  test('an archived conversation shows its summary and has no composer', async () => {
    serveRead(() =>
      readBody(pair, { archived: true, summary: 'We **chose** boots.' }),
    )
    const onNewChat = vi.fn()
    screenOf({ onNewChat })
    expect(await screen.findByText('chose')).toBeInTheDocument()
    expect(screen.queryByLabelText('Message')).toBeNull()
    await userEvent.click(
      screen.getByRole('button', { name: 'Start a new chat' }),
    )
    expect(onNewChat).toHaveBeenCalled()
  })

  test('a conversation deleted in another tab shows not found and a link to the list', async () => {
    server.use(
      http.get(`/api/conversations/${ID}`, () =>
        HttpResponse.json({ error: 'not_found' }, { status: 404 }),
      ),
    )
    screenOf()
    expect(await screen.findByText(/not found/i)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /back to the list/i }),
    ).toHaveAttribute('href', '/')
  })

  test('suggests a new chat when the conversation has been idle', async () => {
    serveRead(() =>
      readBody(pair, {
        conversation: conversationItem({
          updatedAt: '2020-01-01T00:00:00.000Z',
        }),
      }),
    )
    screenOf()
    expect(await screen.findByText(/getting long/i)).toBeInTheDocument()
  })

  test('regenerate shows only the newest answer', async () => {
    let regenerated = false
    let stored: Parameters<typeof readBody>[0] = pair
    serveRead(() => readBody(stored))
    const bodies: unknown[] = []
    server.use(
      http.post(
        `/api/conversations/${ID}/messages/${ASSISTANT_MSG}/regenerate`,
        () => {
          regenerated = true
          stored = [pair[0] as never]
          return HttpResponse.json(readBody(stored))
        },
      ),
      http.post('/api/chat', async ({ request }) => {
        bodies.push(await request.json())
        stored = [
          pair[0] as never,
          {
            id: '0190a1b2-0000-7000-8000-0000000000a3',
            role: 'assistant',
            parts: [textPart('second try')],
          },
        ]
        return answerResponse(
          'second try',
          '0190a1b2-0000-7000-8000-0000000000a3',
        )
      }),
    )
    screenOf()
    await userEvent.click(
      await screen.findByRole('button', { name: 'Regenerate' }),
    )
    expect(await screen.findByText('second try')).toBeInTheDocument()
    expect(regenerated).toBe(true)
    expect(bodies).toEqual([{ conversationId: ID }])
    expect(screen.queryByText('hi there')).toBeNull()
  })

  test('a failed regenerate does not put the earlier answered message back in the composer', async () => {
    let sent = false
    serveRead(() =>
      readBody(
        sent
          ? [
              { id: USER_MSG, role: 'user', parts: [textPart('first words')] },
              {
                id: ASSISTANT_MSG,
                role: 'assistant',
                parts: [textPart('welcome')],
              },
            ]
          : [],
      ),
    )
    let chats = 0
    server.use(
      http.post(`/api/conversations/${ID}/messages/:messageId/regenerate`, () =>
        HttpResponse.json(
          readBody([
            { id: USER_MSG, role: 'user', parts: [textPart('first words')] },
          ]),
        ),
      ),
      http.post('/api/chat', () => {
        chats += 1
        sent = true
        return chats === 1
          ? answerResponse('welcome')
          : HttpResponse.json({ error: 'turn_running' }, { status: 409 })
      }),
    )
    screenOf()
    const box = await screen.findByLabelText('Message')
    await userEvent.type(box, 'first words{Enter}')
    await userEvent.click(
      await screen.findByRole('button', { name: 'Regenerate' }),
    )
    expect(await screen.findByText(/already being answered/)).toBeVisible()
    expect(screen.getByLabelText('Message')).toHaveValue('')
  })

  test('a double click on Regenerate asks the server once', async () => {
    serveRead(() => readBody(pair))
    let regenerated = 0
    server.use(
      http.post(
        `/api/conversations/${ID}/messages/${ASSISTANT_MSG}/regenerate`,
        async () => {
          regenerated += 1
          await new Promise(resolve => setTimeout(resolve, 50))
          return HttpResponse.json(readBody([pair[0] as never]))
        },
      ),
      http.post('/api/chat', () => answerResponse('second try')),
    )
    screenOf()
    await userEvent.dblClick(
      await screen.findByRole('button', { name: 'Regenerate' }),
    )
    expect(await screen.findByText('second try')).toBeInTheDocument()
    expect(regenerated).toBe(1)
  })

  test('a double click on Save asks the server to edit once', async () => {
    serveRead(() => readBody(pair))
    let edited = 0
    server.use(
      http.post(
        `/api/conversations/${ID}/messages/${USER_MSG}/edit`,
        async () => {
          edited += 1
          await new Promise(resolve => setTimeout(resolve, 50))
          return HttpResponse.json(
            readBody([
              { id: USER_MSG, role: 'user', parts: [textPart('hello again')] },
            ]),
          )
        },
      ),
      http.post('/api/chat', () => answerResponse('new answer')),
    )
    screenOf()
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    const box = screen.getByLabelText('Edit message')
    await userEvent.clear(box)
    await userEvent.type(box, 'hello again')
    await userEvent.dblClick(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('new answer')).toBeInTheDocument()
    expect(edited).toBe(1)
  })

  test('a spend-cap error chunk in the stream shows its text with the reset time', async () => {
    serveRead(() => readBody([]))
    const live = controlledStream()
    server.use(http.post('/api/chat', () => live.response()))
    screenOf()
    await userEvent.type(await screen.findByLabelText('Message'), 'go{Enter}')
    live.push({ type: 'start', messageId: ASSISTANT_MSG })
    live.push({
      type: 'error',
      errorText: 'Daily usage limit reached. It resets at 00:00 UTC.',
    })
    live.close()
    expect(await screen.findByText(/resets at 00:00 UTC/)).toBeVisible()
  })

  test('a send refused 429 rate_limited shows a sentence, not the code', async () => {
    serveRead(() => readBody([]))
    server.use(
      http.post('/api/chat', () =>
        HttpResponse.json({ error: 'rate_limited' }, { status: 429 }),
      ),
    )
    screenOf()
    await userEvent.type(await screen.findByLabelText('Message'), 'go{Enter}')
    expect(await screen.findByText(/message limit for this hour/)).toBeVisible()
    expect(screen.queryByText('rate_limited')).toBeNull()
  })

  test('a send refused 409 turn_running shows a sentence, not the code', async () => {
    serveRead(() => readBody([]))
    server.use(
      http.post('/api/chat', () =>
        HttpResponse.json({ error: 'turn_running' }, { status: 409 }),
      ),
    )
    screenOf()
    await userEvent.type(await screen.findByLabelText('Message'), 'go{Enter}')
    expect(await screen.findByText(/already being answered/)).toBeVisible()
  })

  test('a regenerate refused with turn_running says why', async () => {
    serveRead(() => readBody(pair))
    server.use(
      http.post(
        `/api/conversations/${ID}/messages/${ASSISTANT_MSG}/regenerate`,
        () => HttpResponse.json({ error: 'turn_running' }, { status: 409 }),
      ),
    )
    screenOf()
    await userEvent.click(
      await screen.findByRole('button', { name: 'Regenerate' }),
    )
    expect(await screen.findByText(/already being answered/)).toBeVisible()
  })

  test('edit shows the edited message and its new answer', async () => {
    let stored: Parameters<typeof readBody>[0] = pair
    serveRead(() => readBody(stored))
    const edits: unknown[] = []
    const bodies: unknown[] = []
    server.use(
      http.post(
        `/api/conversations/${ID}/messages/${USER_MSG}/edit`,
        async ({ request }) => {
          edits.push(await request.json())
          stored = [
            { id: USER_MSG, role: 'user', parts: [textPart('hello again')] },
          ]
          return HttpResponse.json(readBody(stored))
        },
      ),
      http.post('/api/chat', async ({ request }) => {
        bodies.push(await request.json())
        stored = [
          ...stored,
          {
            id: '0190a1b2-0000-7000-8000-0000000000a3',
            role: 'assistant',
            parts: [textPart('new answer')],
          },
        ]
        return answerResponse(
          'new answer',
          '0190a1b2-0000-7000-8000-0000000000a3',
        )
      }),
    )
    screenOf()
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    const box = screen.getByLabelText('Edit message')
    await userEvent.clear(box)
    await userEvent.type(box, 'hello again')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('new answer')).toBeInTheDocument()
    expect(screen.getByText('hello again')).toBeInTheDocument()
    expect(screen.queryByText('hi there')).toBeNull()
    expect(edits).toEqual([
      { clientId: expect.any(String) as string, text: 'hello again' },
    ])
    expect(bodies).toEqual([{ conversationId: ID }])
  })

  test('editing a message that held a pasted item shows the item in its original order', async () => {
    serveRead(() =>
      readBody([
        {
          id: USER_MSG,
          role: 'user',
          parts: [
            textPart('is this good?\n\n'),
            {
              type: 'data-pasted-item',
              data: {
                id: '0b6f2a52-7d0c-4c0e-9d57-5f2f3f1d7a10',
                text: 'Item Class: Boots',
                summary: 's',
              },
            },
            textPart('\n\nthanks'),
          ],
        },
      ]),
    )
    screenOf()
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    expect(screen.getByLabelText('Edit message')).toHaveValue(
      'is this good?\n\nItem Class: Boots\n\nthanks',
    )
  })

  test('offers the actions slot beside Regenerate for a finished answer only', async () => {
    serveRead(() => readBody(pair))
    screenOf({ renderActions: () => <span>feedback</span> })
    const regenerate = await screen.findByRole('button', { name: 'Regenerate' })
    expect(
      within(regenerate.parentElement as HTMLElement).getByText('feedback'),
    ).toBeInTheDocument()
  })

  test('sends the first message once in StrictMode', async () => {
    let sent = false
    serveRead(() =>
      readBody(
        sent
          ? [
              { id: USER_MSG, role: 'user', parts: [textPart('first words')] },
              {
                id: ASSISTANT_MSG,
                role: 'assistant',
                parts: [textPart('welcome')],
              },
            ]
          : [],
      ),
    )
    const bodies: unknown[] = []
    server.use(
      http.post('/api/chat', async ({ request }) => {
        bodies.push(await request.json())
        sent = true
        return answerResponse('welcome')
      }),
    )
    screenOf({ firstMessage: 'first words', onFirstMessageSent: vi.fn() }, true)
    expect(await screen.findByText('welcome')).toBeInTheDocument()
    expect(bodies).toHaveLength(1)
  })
})
