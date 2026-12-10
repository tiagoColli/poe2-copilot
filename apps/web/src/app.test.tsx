import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { StrictMode } from 'react'
import { describe, expect, test } from 'vitest'
import { createTestRouter } from './app'
import { createQueryClient } from './lib/query-client'
import {
  answerResponse,
  ASSISTANT_MSG,
  conversationItem,
  ID,
  readBody,
  textPart,
  createMockApi,
  USER_MSG,
} from './test-msw'

const server = createMockApi()
const OTHER = '0190a1b2-0000-7000-8000-000000000009'

function renderApp(path: string, strict = false) {
  const router = createTestRouter(path)
  const client = createQueryClient({
    retry: false,
    onSignedOut: () => void router.navigate({ to: '/sign-in' }),
  })
  const tree = (
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  render(strict ? <StrictMode>{tree}</StrictMode> : tree)
  return router
}

function serveList(items: unknown[]) {
  server.use(http.get('/api/conversations', () => HttpResponse.json(items)))
}

const pair = [
  { id: USER_MSG, role: 'user' as const, parts: [textPart('hello')] },
  {
    id: ASSISTANT_MSG,
    role: 'assistant' as const,
    parts: [textPart('hi there')],
  },
]

describe('the chat app', () => {
  test('lists the conversations and opens one', async () => {
    serveList([
      conversationItem(),
      conversationItem({ id: OTHER, title: 'Rings' }),
    ])
    server.use(
      http.get(`/api/conversations/${ID}`, () =>
        HttpResponse.json(readBody(pair)),
      ),
    )
    const router = renderApp('/')
    const list = await screen.findByRole('navigation', {
      name: 'Conversations',
    })
    expect(await within(list).findByText('Rings')).toBeInTheDocument()
    await userEvent.click(within(list).getByText('Boots'))
    expect(await screen.findByText('hi there')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe(`/c/${ID}`)
  })

  test('an empty list shows an empty state', async () => {
    serveList([])
    renderApp('/')
    expect(await screen.findByText(/no conversations yet/i)).toBeInTheDocument()
  })

  test('New chat is on every screen, and the shell is two columns with a minimum width', async () => {
    serveList([conversationItem()])
    server.use(
      http.get(`/api/conversations/${ID}`, () =>
        HttpResponse.json(readBody(pair)),
      ),
    )
    renderApp(`/c/${ID}`)
    expect(
      await screen.findByRole('button', { name: 'New chat' }),
    ).toBeInTheDocument()
    const shell = screen.getByTestId('list-column').parentElement as HTMLElement
    expect(shell.className).toContain('grid-cols-')
    expect(shell.className).toContain('min-w-')
    expect(screen.getByTestId('conversation-column')).toBeInTheDocument()
  })

  test('a 401 goes to the sign-in page', async () => {
    server.use(
      http.get('/api/conversations', () =>
        HttpResponse.json({ error: 'unauthorized' }, { status: 401 }),
      ),
    )
    const router = renderApp('/')
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/sign-in')
    })
  })

  test('renames a conversation: Enter saves, Escape cancels, empty is rejected', async () => {
    let items = [conversationItem()]
    const patches: unknown[] = []
    server.use(
      http.get('/api/conversations', () => HttpResponse.json(items)),
      http.patch(`/api/conversations/${ID}`, async ({ request }) => {
        const body = (await request.json()) as { title: string }
        patches.push(body)
        items = [conversationItem({ title: body.title })]
        return HttpResponse.json(items[0])
      }),
    )
    renderApp('/')
    await userEvent.click(
      await screen.findByRole('button', { name: 'Rename Boots' }),
    )
    let box = screen.getByLabelText('Conversation title')
    await userEvent.clear(box)
    await userEvent.type(box, '{Enter}')
    expect(screen.getByLabelText('Conversation title')).toBeInTheDocument()
    await userEvent.type(box, 'Ignored{Escape}')
    expect(screen.getByText('Boots')).toBeInTheDocument()
    expect(patches).toHaveLength(0)
    await userEvent.click(screen.getByRole('button', { name: 'Rename Boots' }))
    box = screen.getByLabelText('Conversation title')
    await userEvent.clear(box)
    await userEvent.type(box, 'Rings{Enter}')
    expect(await screen.findByText('Rings')).toBeInTheDocument()
    expect(patches).toEqual([{ title: 'Rings' }])
  })

  test('deleting the open conversation asks first and goes to the new chat screen', async () => {
    let items = [conversationItem()]
    server.use(
      http.get('/api/conversations', () => HttpResponse.json(items)),
      http.get(`/api/conversations/${ID}`, () =>
        HttpResponse.json(readBody(pair)),
      ),
      http.delete(`/api/conversations/${ID}`, () => {
        items = []
        return new HttpResponse(null, { status: 204 })
      }),
    )
    const router = renderApp(`/c/${ID}`)
    await screen.findByText('hi there')
    await userEvent.click(screen.getByRole('button', { name: 'Delete Boots' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/')
    })
    expect(await screen.findByText(/no conversations yet/i)).toBeInTheDocument()
  })

  test('the first message of a new chat is sent once and its answer streams in the new route', async () => {
    let created = false
    let sent = false
    const bodies: unknown[] = []
    server.use(
      http.get('/api/conversations', () =>
        HttpResponse.json(created ? [conversationItem({ title: null })] : []),
      ),
      http.post('/api/conversations', () => {
        created = true
        return HttpResponse.json(conversationItem({ title: null }), {
          status: 201,
        })
      }),
      http.get(`/api/conversations/${ID}`, () =>
        HttpResponse.json(
          readBody(
            sent
              ? [
                  {
                    id: USER_MSG,
                    role: 'user',
                    parts: [textPart('first words')],
                  },
                  {
                    id: ASSISTANT_MSG,
                    role: 'assistant',
                    parts: [textPart('welcome')],
                  },
                ]
              : [],
          ),
        ),
      ),
      http.post('/api/chat', async ({ request }) => {
        bodies.push(await request.json())
        sent = true
        return answerResponse('welcome')
      }),
    )
    const router = renderApp('/', true)
    await userEvent.type(
      await screen.findByLabelText('Message'),
      'first words{Enter}',
    )
    expect(await screen.findByText('welcome')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe(`/c/${ID}`)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({
      conversationId: ID,
      message: { text: 'first words' },
    })
  })
})
