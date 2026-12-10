import { render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import type { ToolPart } from '../chat/ui/tool-call-row'
import { fixtures } from './fixtures'
import { registeredCards } from './registry'
import { ToolCard } from './tool-card'

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const IMPORTED = Date.parse('2026-09-01T10:00:00.000Z')

const part = (fields: Record<string, unknown>) =>
  ({
    type: 'tool-league_state',
    toolCallId: 'c',
    input: { league: 'secret-input' },
    state: 'output-available',
    ...fields,
  }) as unknown as ToolPart

describe('ToolCard', () => {
  test('a registered tool with a valid result draws its card', () => {
    render(
      <ToolCard now={NOW} part={part({ output: fixtures['league_state'] })} />,
    )
    expect(screen.getByTestId('league-state-card')).toBeInTheDocument()
  })

  test('a registered tool whose result no longer matches draws the generic card with a note', () => {
    render(<ToolCard now={NOW} part={part({ output: { league: 1 } })} />)
    expect(screen.getByTestId('generic-card')).toBeInTheDocument()
    expect(screen.getByText(/no longer matches/i)).toBeInTheDocument()
  })

  test('a tool without a card gets the generic card with its origins', () => {
    render(
      <ToolCard
        now={NOW}
        part={part({
          type: 'tool-economy_leagues',
          output: {
            origins: [
              { source: 'poe.ninja', fetchedAt: '2026-12-10T11:00:00.000Z' },
            ],
          },
        })}
      />,
    )
    expect(screen.getByTestId('generic-card')).toBeInTheDocument()
    expect(screen.getByText('poe.ninja')).toBeInTheDocument()
  })

  test('a failed tool call shows as a failure with the safe message and never its input', () => {
    render(
      <ToolCard
        now={NOW}
        part={part({ state: 'output-error', errorText: 'Unknown league: X' })}
      />,
    )
    expect(screen.getByTestId('failure-card')).toBeInTheDocument()
    expect(screen.queryByText(/secret-input/)).toBeNull()
  })

  test('a dynamic tool part draws the same card as a static one', () => {
    const { container: a } = render(
      <ToolCard now={NOW} part={part({ output: fixtures['league_state'] })} />,
    )
    const { container: b } = render(
      <ToolCard
        now={NOW}
        part={part({
          type: 'dynamic-tool',
          toolName: 'league_state',
          output: fixtures['league_state'],
        })}
      />,
    )
    expect(b.innerHTML).toBe(a.innerHTML)
  })

  test('a running call draws nothing', () => {
    const { container } = render(
      <ToolCard now={NOW} part={part({ state: 'input-available' })} />,
    )
    expect(container.innerHTML).toBe('')
  })

  test('an old part shows its age relative to now and differs only in the age text', () => {
    const output = fixtures['league_state']
    const hour = render(
      <ToolCard now={IMPORTED + 3_600_000} part={part({ output })} />,
    ).container.innerHTML
    document.body.innerHTML = ''
    const days = render(
      <ToolCard now={IMPORTED + 3 * 86_400_000} part={part({ output })} />,
    ).container.innerHTML
    expect(hour).not.toBe(days)
    const strip = (html: string) =>
      html.replace(/imported [^<]*ago/, 'imported AGE')
    expect(strip(hour)).toBe(strip(days))
  })

  test('every registered card has a fixture that draws it', () => {
    for (const tool of registeredCards()) {
      expect(fixtures[tool], tool).toBeDefined()
      const { container } = render(
        <ToolCard
          now={NOW}
          part={part({ type: `tool-${tool}`, output: fixtures[tool] })}
        />,
      )
      expect(
        container.querySelector('[data-testid="generic-card"]'),
        tool,
      ).toBeNull()
    }
  })
})
