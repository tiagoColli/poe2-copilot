import { render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { ToolCallRow, type ToolPart } from './tool-call-row'

const part = (fields: Record<string, unknown>) =>
  ({
    type: 'tool-league_state',
    toolCallId: 'c',
    input: {},
    ...fields,
  }) as unknown as ToolPart

describe('ToolCallRow', () => {
  test.each([
    ['input-streaming', 'running'],
    ['input-available', 'running'],
    ['output-available', 'done'],
    ['output-error', 'failed'],
  ])('%s reads as %s', (state, label) => {
    render(<ToolCallRow part={part({ state, output: {}, errorText: 'x' })} />)
    expect(screen.getByTestId('tool-call')).toHaveAttribute('data-state', label)
  })

  test('a dynamic tool and a static tool both show their name', () => {
    render(
      <>
        <ToolCallRow part={part({ state: 'input-available' })} />
        <ToolCallRow
          part={
            {
              type: 'dynamic-tool',
              toolName: 'kb_search',
              toolCallId: 'd',
              state: 'input-available',
              input: {},
            } as unknown as ToolPart
          }
        />
      </>,
    )
    expect(screen.getByText('league_state')).toBeInTheDocument()
    expect(screen.getByText('kb_search')).toBeInTheDocument()
  })

  test('a long error is clipped and not rendered as markdown', () => {
    render(
      <ToolCallRow
        part={part({
          state: 'output-error',
          errorText: `**bold** ${'x'.repeat(500)}`,
        })}
      />,
    )
    const text = screen.getByText(/\*\*bold\*\*/)
    expect(text.textContent.length).toBeLessThanOrEqual(301)
    expect(document.querySelector('strong')).toBeNull()
  })

  test('renderOutput receives every finished state, and nothing while running', () => {
    const renderOutput = vi.fn(() => <span>card</span>)
    const { rerender } = render(
      <ToolCallRow
        part={part({ state: 'input-available' })}
        renderOutput={renderOutput}
      />,
    )
    expect(renderOutput).not.toHaveBeenCalled()
    rerender(
      <ToolCallRow
        part={part({ state: 'output-available', output: {} })}
        renderOutput={renderOutput}
      />,
    )
    rerender(
      <ToolCallRow
        part={part({ state: 'output-error', errorText: 'e' })}
        renderOutput={renderOutput}
      />,
    )
    expect(renderOutput).toHaveBeenCalledTimes(2)
  })

  test.each(['input-available', 'output-available', 'output-error'])(
    'a memory_save call in state %s shows its text and a link to /memory',
    state => {
      render(
        <ToolCallRow
          part={part({
            type: 'tool-memory_save',
            state,
            input: { text: 'I play bow builds' },
            output: {},
            errorText: 'nope',
          })}
        />,
      )
      expect(screen.getByText(/I play bow builds/)).toBeInTheDocument()
      expect(screen.getByRole('link')).toHaveAttribute('href', '/memory')
    },
  )
})
