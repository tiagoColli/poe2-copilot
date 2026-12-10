import { render, screen } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { MessageParts } from './message-parts'

function message(parts: unknown[]): UIMessage {
  return { id: 'm1', role: 'assistant', parts } as UIMessage
}

const fetchSpy = vi.fn()
const imageSrc = vi.fn()
let descriptor: PropertyDescriptor | undefined

beforeEach(() => {
  vi.stubGlobal('fetch', fetchSpy)
  descriptor = Object.getOwnPropertyDescriptor(
    HTMLImageElement.prototype,
    'src',
  )
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    configurable: true,
    get: () => '',
    set: imageSrc,
  })
})

afterEach(() => {
  if (descriptor)
    Object.defineProperty(HTMLImageElement.prototype, 'src', descriptor)
  vi.unstubAllGlobals()
  fetchSpy.mockReset()
  imageSrc.mockReset()
})

describe('MessageParts', () => {
  test('ignores parts the model could use to load something', () => {
    const { container } = render(
      <MessageParts
        markdown
        message={message([
          { type: 'reasoning', text: 'thinking', state: 'done' },
          {
            type: 'file',
            mediaType: 'image/png',
            url: 'https://evil.example/a.png',
          },
          { type: 'source-url', sourceId: 's', url: 'https://evil.example/' },
          { type: 'custom-content', value: 'x' },
          { type: 'step-start' },
          { type: 'data-x', data: { url: 'https://evil.example/' } },
          { type: 'data-unread-item', data: { text: 'hidden' } },
        ])}
      />,
    )
    expect(container.innerHTML).toBe('')
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(imageSrc).not.toHaveBeenCalled()
  })

  test('renders a turn error part as clipped text', () => {
    render(
      <MessageParts
        markdown
        message={message([
          {
            type: 'data-turn-error',
            data: { code: 'x', message: `<b>why</b>${'y'.repeat(500)}` },
          },
        ])}
      />,
    )
    const alert = screen.getByRole('alert')
    expect(alert.textContent.length).toBeLessThanOrEqual(301)
    expect(alert.textContent).toContain('<b>why</b>')
    expect(alert.querySelector('b')).toBeNull()
  })

  test('renders a pasted item as its own plain block and user text as plain text', () => {
    const { container } = render(
      <MessageParts
        markdown={false}
        message={{
          id: 'u',
          role: 'user',
          parts: [
            { type: 'text', text: '**is this good?**' },
            {
              type: 'data-pasted-item',
              data: {
                id: '0b6f2a52-7d0c-4c0e-9d57-5f2f3f1d7a10',
                text: 'Item Class: Boots',
                summary: 'Boots',
              },
            } as never,
          ],
        }}
      />,
    )
    expect(container.querySelector('strong')).toBeNull()
    expect(screen.getByText('**is this good?**')).toBeInTheDocument()
    expect(screen.getByTestId('pasted-item')).toHaveTextContent(
      'Item Class: Boots',
    )
  })

  test('renders assistant text as markdown', () => {
    render(
      <MessageParts
        markdown
        message={message([{ type: 'text', text: 'a **b**' }])}
      />,
    )
    expect(document.querySelector('[data-streamdown="strong"]')).not.toBeNull()
  })
})
