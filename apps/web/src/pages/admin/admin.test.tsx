import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'
import { createTestRouter } from '../../app'
import { createQueryClient } from '../../lib/query-client'
import { createMockApi } from '../../test-msw'
import usageFixture from './fixtures/usage.json'

const server = createMockApi()
const U1 = '0190a1b2-0000-7000-8000-0000000000c1'
const C1 = '0190a1b2-0000-7000-8000-0000000000d1'

function renderAt(path: string) {
  const router = createTestRouter(path)
  const client = createQueryClient({ retry: false, onSignedOut: () => {} })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

function serveShell(role: string) {
  server.use(
    http.get('/api/auth/get-session', () =>
      HttpResponse.json({ user: { role } }),
    ),
    http.get('/api/conversations', () => HttpResponse.json([])),
  )
}

function adminItem(id: string, title: string) {
  return {
    id,
    title,
    userId: U1,
    userName: 'Ann',
    userEmail: 'ann@example.com',
    createdAt: '2026-12-09T10:00:00.000Z',
    updatedAt: '2026-12-09T10:00:00.000Z',
    archived: false,
    cost: 0.5,
    pendingCosts: 0,
  }
}

describe('admin section', () => {
  test('the Admin link shows for an admin only', async () => {
    serveShell('admin')
    renderAt('/')
    expect(await screen.findByRole('link', { name: 'Admin' })).toBeTruthy()
  })

  test('a member sees no Admin link', async () => {
    serveShell('member')
    renderAt('/')
    await screen.findByTestId('list-column')
    await waitFor(() => {
      expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull()
    })
  })

  test('the conversations list loads more and shows hostile titles as text', async () => {
    serveShell('admin')
    server.use(
      http.get('/api/admin/conversations', ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor')
        return HttpResponse.json(
          cursor === null
            ? {
                items: [adminItem(C1, '<img src=x onerror=alert(1)>')],
                next: 'n1',
              }
            : { items: [adminItem(U1, 'Second')], next: null },
        )
      }),
    )
    renderAt('/admin/conversations')
    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(await screen.findByText('Second')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  test('a member typing an admin address gets Not allowed, no admin tabs and no admin request', async () => {
    serveShell('member')
    let asked = false
    server.use(
      http.get('/api/admin/reports', () => {
        asked = true
        return HttpResponse.json({ error: 'forbidden' }, { status: 403 })
      }),
    )
    renderAt('/admin/reports')
    expect((await screen.findByRole('alert')).textContent).toBe('Not allowed')
    expect(screen.queryByRole('navigation', { name: 'Admin' })).toBeNull()
    expect(asked).toBe(false)
  })

  test('a refused admin call (403) says Not allowed, not a generic load error', async () => {
    serveShell('admin')
    server.use(
      http.get('/api/admin/reports', () =>
        HttpResponse.json({ error: 'forbidden' }, { status: 403 }),
      ),
    )
    renderAt('/admin/reports')
    expect((await screen.findByRole('alert')).textContent).toBe('Not allowed')
    expect(screen.getByRole('navigation', { name: 'Admin' })).toBeTruthy()
  })

  test('a failed admin call that is not a 403 says it could not load', async () => {
    serveShell('admin')
    server.use(
      http.get('/api/admin/reports', () =>
        HttpResponse.json({ error: 'internal' }, { status: 500 }),
      ),
    )
    renderAt('/admin/reports')
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Could not load reports.',
    )
  })

  test('usage shows the caps with their reset times, each person with their amounts, the unattributed bucket and the total', async () => {
    serveShell('admin')
    server.use(
      http.get('/api/admin/usage', () => HttpResponse.json(usageFixture)),
      http.get('/api/admin/users', () =>
        HttpResponse.json([
          {
            id: '0195f8a0-0000-7000-8000-0000000000a1',
            name: 'Ann',
            email: 'ann@example.com',
            role: 'member',
            createdAt: '2026-12-09T10:00:00.000Z',
          },
        ]),
      ),
    )
    renderAt('/admin/usage')
    const summary = await screen.findByText(/Daily cap/)
    expect(summary.textContent).toContain('Daily cap $2.00')
    expect(summary.textContent).toContain('2026-12-10')
    expect(summary.textContent).toContain('Monthly cap $20.00')
    expect(summary.textContent).toContain('2027-01-01')
    const rowOf = (name: string) =>
      within(screen.getByRole('row', { name: new RegExp(name) }))
    await waitFor(() => {
      expect(screen.getByRole('rowheader', { name: 'Ann' })).toBeTruthy()
    })
    expect(
      rowOf('Ann')
        .getAllByRole('cell')
        .map(cell => cell.textContent),
    ).toEqual(['$0.4321', '$3.50'])
    expect(
      rowOf('0195f8a0-0000-7000-8000-0000000000b1')
        .getAllByRole('cell')
        .map(cell => cell.textContent),
    ).toEqual(['$0.0000', '$0.0123'])
    expect(
      rowOf('Deleted users and background jobs')
        .getAllByRole('cell')
        .map(cell => cell.textContent),
    ).toEqual(['$0.0500', '$1.20'])
    expect(
      rowOf('Total')
        .getAllByRole('cell')
        .map(cell => cell.textContent),
    ).toEqual(['$0.4821', '$4.71'])
  })

  test('usage with no caps says none', async () => {
    serveShell('admin')
    server.use(
      http.get('/api/admin/usage', () =>
        HttpResponse.json({
          ...usageFixture,
          dailyCap: null,
          monthlyCap: null,
        }),
      ),
      http.get('/api/admin/users', () => HttpResponse.json([])),
    )
    renderAt('/admin/usage')
    const summary = await screen.findByText(/Daily cap/)
    expect(summary.textContent).toContain('Daily cap none')
    expect(summary.textContent).toContain('Monthly cap none')
  })

  test('deleting a person needs the typed email and shows the 409 message', async () => {
    serveShell('admin')
    server.use(
      http.get('/api/admin/users', () =>
        HttpResponse.json([
          {
            id: U1,
            name: 'Ann',
            email: 'ann@example.com',
            role: 'member',
            createdAt: '2026-12-09T10:00:00.000Z',
          },
        ]),
      ),
      http.get('/api/admin/invites', () => HttpResponse.json([])),
      http.post(`/api/admin/users/${U1}/delete`, () =>
        HttpResponse.json({ error: 'last_admin' }, { status: 409 }),
      ),
    )
    renderAt('/admin/people')
    await userEvent.click(
      await screen.findByRole('button', { name: 'Delete ann@example.com' }),
    )
    const dialog = await screen.findByRole('dialog')
    const confirm = within(dialog).getByRole('button', {
      name: 'Delete person',
    })
    expect((confirm as HTMLButtonElement).disabled).toBe(true)
    await userEvent.type(
      within(dialog).getByLabelText('Type the email to confirm'),
      'ann@example.com',
    )
    await userEvent.click(confirm)
    expect(
      await within(dialog).findByText('The last admin cannot be deleted.'),
    ).toBeTruthy()
  })
  test('the detail shows steps in collapsed details and hostile text as text', async () => {
    serveShell('admin')
    const hostile = '<a href="https://evil.test">x</a>'
    server.use(
      http.get(`/api/admin/conversations/${C1}`, () =>
        HttpResponse.json({
          conversation: {
            ...adminItem(C1, 'T'),
            createdAt: '2026-12-09T10:00:00.000Z',
          },
          summary: null,
          path: [
            {
              id: U1,
              role: 'assistant',
              status: 'complete',
              createdAt: '2026-12-09T10:00:00.000Z',
              parts: [{ type: 'text', text: hostile }],
            },
          ],
          problems: [],
          otherVersions: 0,
          modelCalls: [
            {
              id: 'm1',
              messageId: U1,
              purpose: 'answer',
              model: 'x/y',
              provider: null,
              inputTokens: 10,
              outputTokens: 5,
              cachedTokens: null,
              cost: null,
              ended: null,
              createdAt: '2026-12-09T10:00:00.000Z',
            },
          ],
          toolCalls: [
            {
              id: 't1',
              messageId: U1,
              toolCallId: 'c',
              name: 'price_check',
              arguments: { q: hostile },
              result: { r: hostile },
              status: 'ok',
              durationMs: 12,
              origins: [],
              createdAt: '2026-12-09T10:00:00.000Z',
            },
          ],
          cost: { total: 0, pending: 1 },
        }),
      ),
    )
    renderAt(`/admin/conversations/${C1}`)
    expect(await screen.findByText(hostile)).toBeTruthy()
    expect(document.querySelector('a[href="https://evil.test"]')).toBeNull()
    expect(screen.getByText(/cost pending/)).toBeTruthy()
    expect(screen.getByText(/price_check/).closest('details')).toBeTruthy()
  })

  test('a damaged report says so and shows no copy', async () => {
    serveShell('admin')
    server.use(
      http.get(`/api/admin/reports/${C1}`, () =>
        HttpResponse.json({
          id: C1,
          userId: U1,
          userEmail: 'ann@example.com',
          conversationId: C1,
          messageId: U1,
          createdAt: '2026-12-09T10:00:00.000Z',
          comment: '<b>bad</b>',
          evalCaseId: null,
          damaged: true,
          evalMarkedAt: null,
          copy: null,
        }),
      ),
    )
    renderAt(`/admin/reports/${C1}`)
    expect(await screen.findByText('<b>bad</b>')).toBeTruthy()
    expect(screen.getByText(/damaged/)).toBeTruthy()
  })
})
