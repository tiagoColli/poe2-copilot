import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'
import { createQueryClient } from '@/lib/query-client'
import { createMockApi } from '@/test-msw'
import { MemoryPage } from './memory'

const server = createMockApi()

const ID_1 = '0195f8a0-0000-7000-8000-000000000001'
const ID_2 = '0195f8a0-0000-7000-8000-000000000002'

const entry = (overrides: Record<string, unknown> = {}) => ({
  id: ID_1,
  text: 'prefers melee builds',
  league: null,
  leagueEnded: false,
  createdAt: '2026-12-09T10:00:00.000Z',
  ...overrides,
})

function renderPage() {
  render(
    <QueryClientProvider client={createQueryClient({ retry: false })}>
      <MemoryPage />
    </QueryClientProvider>,
  )
}

describe('the memory page', () => {
  test('renders the entries with their date and league tag and marks an ended league', async () => {
    server.use(
      http.get('/api/memory', () =>
        HttpResponse.json([
          entry(),
          entry({
            id: ID_2,
            text: 'plays Dawn',
            league: 'Dawn',
            leagueEnded: true,
          }),
        ]),
      ),
    )
    renderPage()
    const first = (await screen.findByText('prefers melee builds')).closest(
      'li',
    )
    expect(first).toHaveTextContent('2026-12-09')
    const second = screen.getByText('plays Dawn').closest('li')
    expect(second).toHaveTextContent('Dawn')
    expect(second).toHaveTextContent(/league ended/i)
    expect(first).not.toHaveTextContent(/league ended/i)
  })

  test('deleting calls DELETE /api/memory/<id> and removes the row', async () => {
    let rows = [entry()]
    let deleted: string | undefined
    server.use(
      http.get('/api/memory', () => HttpResponse.json(rows)),
      http.delete('/api/memory/:id', ({ params }) => {
        deleted = String(params.id)
        rows = []
        return new HttpResponse(null, { status: 204 })
      }),
    )
    renderPage()
    const row = (await screen.findByText('prefers melee builds')).closest('li')
    if (row === null) throw new Error('no row')
    await userEvent.click(within(row).getByRole('button', { name: /delete/i }))
    expect(await screen.findByText(/nothing saved yet/i)).toBeInTheDocument()
    expect(deleted).toBe(ID_1)
  })

  test('says so when nothing is saved and warns that summaries may still mention a deleted entry', async () => {
    server.use(http.get('/api/memory', () => HttpResponse.json([])))
    renderPage()
    expect(await screen.findByText(/nothing saved yet/i)).toBeInTheDocument()
    expect(
      screen.getByText(/summaries of past chats may still mention it/i),
    ).toBeInTheDocument()
  })

  test('a server error shows a message', async () => {
    server.use(
      http.get('/api/memory', () => HttpResponse.json({}, { status: 500 })),
    )
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not load/i,
    )
  })

  test('a failed delete shows a message and keeps the row', async () => {
    server.use(
      http.get('/api/memory', () => HttpResponse.json([entry()])),
      http.delete('/api/memory/:id', () =>
        HttpResponse.json({ error: 'not_found' }, { status: 404 }),
      ),
    )
    renderPage()
    await userEvent.click(
      await screen.findByRole('button', { name: /delete/i }),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not delete/i,
    )
    expect(screen.getByText('prefers melee builds')).toBeInTheDocument()
  })
})
