import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'
import { createQueryClient } from '@/lib/query-client'
import { createMockApi } from '@/test-msw'
import { AnswerFeedback } from './answer-feedback'

const server = createMockApi()

const CONV = '0195f8a0-0000-7000-8000-0000000000c1'
const MSG = '0195f8a0-0000-7000-8000-0000000000a1'
const OTHER = '0195f8a0-0000-7000-8000-0000000000a2'

function setup(state: {
  ratings: Record<string, 'up' | 'down'>
  reported: string[]
}) {
  const calls: string[] = []
  const bodies: unknown[] = []
  let current = state
  server.use(
    http.get(`/api/conversations/${CONV}/feedback`, () =>
      HttpResponse.json(current),
    ),
    http.put(
      `/api/conversations/${CONV}/messages/${MSG}/rating`,
      async ({ request }) => {
        const body = (await request.json()) as { rating: 'up' | 'down' }
        calls.push(`PUT ${body.rating}`)
        current = {
          ...current,
          ratings: { ...current.ratings, [MSG]: body.rating },
        }
        return HttpResponse.json(body)
      },
    ),
    http.delete(`/api/conversations/${CONV}/messages/${MSG}/rating`, () => {
      calls.push('DELETE')
      const rest = Object.fromEntries(
        Object.entries(current.ratings).filter(([id]) => id !== MSG),
      )
      current = { ...current, ratings: rest }
      return new HttpResponse(null, { status: 204 })
    }),
    http.post(
      `/api/conversations/${CONV}/messages/${MSG}/report`,
      async ({ request }) => {
        calls.push('POST report')
        bodies.push(await request.json())
        current = { ...current, reported: [...current.reported, MSG] }
        return HttpResponse.json({ reported: true }, { status: 201 })
      },
    ),
  )
  render(
    <QueryClientProvider client={createQueryClient({ retry: false })}>
      <AnswerFeedback conversationId={CONV} messageId={MSG} />
    </QueryClientProvider>,
  )
  return { calls, bodies }
}

const pressed = (name: string) =>
  screen.getByRole('button', { name }).getAttribute('aria-pressed')

describe('AnswerFeedback', () => {
  test('shows the saved rating from the feedback route and only for this answer', async () => {
    setup({ ratings: { [MSG]: 'up', [OTHER]: 'down' }, reported: [] })
    await screen.findByRole('button', { name: 'Good answer' })
    await expect.poll(() => pressed('Good answer')).toBe('true')
    expect(pressed('Bad answer')).toBe('false')
  })

  test('clicking Up sets it, clicking it again removes it, clicking Down changes it', async () => {
    const { calls } = setup({ ratings: {}, reported: [] })
    const up = await screen.findByRole('button', { name: 'Good answer' })
    await userEvent.click(up)
    await expect.poll(() => pressed('Good answer')).toBe('true')
    await userEvent.click(up)
    await expect.poll(() => pressed('Good answer')).toBe('false')
    await userEvent.click(screen.getByRole('button', { name: 'Bad answer' }))
    await expect.poll(() => pressed('Bad answer')).toBe('true')
    expect(calls).toEqual(['PUT up', 'DELETE', 'PUT down'])
  })

  test('a failed rating rolls back and says so', async () => {
    setup({ ratings: {}, reported: [] })
    server.use(
      http.put(
        `/api/conversations/${CONV}/messages/${MSG}/rating`,
        () => new HttpResponse(null, { status: 500 }),
      ),
    )
    await userEvent.click(
      await screen.findByRole('button', { name: 'Good answer' }),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not save/i,
    )
    expect(pressed('Good answer')).toBe('false')
  })

  test('Report opens a dialog with the notice and a counter, and Send posts once', async () => {
    const { calls, bodies } = setup({ ratings: {}, reported: [] })
    await userEvent.click(await screen.findByRole('button', { name: 'Report' }))
    expect(
      await screen.findByText(/kept for the developers/i),
    ).toBeInTheDocument()
    expect(screen.getByText('0/2000')).toBeInTheDocument()
    await userEvent.type(
      screen.getByLabelText(/what went wrong/i),
      'wrong price',
    )
    expect(screen.getByText('11/2000')).toBeInTheDocument()
    const send = screen.getByRole('button', { name: 'Send report' })
    await userEvent.click(send)
    expect(
      await screen.findByRole('button', { name: 'Reported' }),
    ).toBeDisabled()
    expect(calls).toEqual(['POST report'])
    expect(bodies).toEqual([{ comment: 'wrong price' }])
  })

  test('an answer already reported shows Reported and no Report button', async () => {
    setup({ ratings: {}, reported: [MSG] })
    expect(
      await screen.findByRole('button', { name: 'Reported' }),
    ).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Report' })).toBeNull()
  })

  test('a failed report keeps the dialog open with its comment and says so', async () => {
    setup({ ratings: {}, reported: [] })
    server.use(
      http.post(
        `/api/conversations/${CONV}/messages/${MSG}/report`,
        () => new HttpResponse(null, { status: 500 }),
      ),
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Report' }))
    await userEvent.type(screen.getByLabelText(/what went wrong/i), 'oops')
    await userEvent.click(screen.getByRole('button', { name: 'Send report' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not send/i,
    )
    expect(screen.getByLabelText(/what went wrong/i)).toHaveValue('oops')
  })
})
