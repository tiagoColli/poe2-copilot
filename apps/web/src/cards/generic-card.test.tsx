import { render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { FailureCard } from './failure-card'
import { GenericCard } from './generic-card'

const NOW = Date.parse('2026-12-10T12:00:00.000Z')

describe('GenericCard', () => {
  test('a result without origins says so and keeps the data collapsed', () => {
    const { container } = render(
      <GenericCard name="ping" output={{ pong: true }} now={NOW} />,
    )
    expect(screen.getByText('ping')).toBeInTheDocument()
    expect(
      screen.getByText(/no source information in this result/i),
    ).toBeInTheDocument()
    expect(container.querySelector('details')).not.toHaveAttribute('open')
  })

  test('a result with origins shows each', () => {
    render(
      <GenericCard
        name="economy_leagues"
        now={NOW}
        output={{
          origins: [
            { source: 'poe.ninja', fetchedAt: '2026-12-10T11:00:00.000Z' },
          ],
        }}
      />,
    )
    expect(screen.getByText('poe.ninja')).toBeInTheDocument()
  })

  test('cuts a 50,000 character result at 4,000 and says so', () => {
    const { container } = render(
      <GenericCard name="x" output={{ text: 'a'.repeat(50_000) }} now={NOW} />,
    )
    expect(container.querySelector('pre')?.textContent.length).toBe(4000)
    expect(screen.getByText('truncated')).toBeInTheDocument()
  })

  test('markup in a string is text', () => {
    const { container } = render(
      <GenericCard
        name="x"
        now={NOW}
        output={{ a: '<script>alert(1)</script><img src=x onerror=alert(1)>' }}
      />,
    )
    expect(container.querySelector('script, img')).toBeNull()
  })
})

describe('FailureCard', () => {
  test('shows the name and the message', () => {
    render(<FailureCard name="league_state" errorText="Unknown league: X" />)
    expect(screen.getByText('Tool failed')).toBeInTheDocument()
    expect(screen.getByText('league_state')).toBeInTheDocument()
    expect(screen.getByText('Unknown league: X')).toBeInTheDocument()
  })

  test('markup is text and a long message is clipped at 300', () => {
    const { container } = render(
      <FailureCard name="x" errorText={`<b>bad</b>${'y'.repeat(5000)}`} />,
    )
    expect(container.querySelector('b')).toBeNull()
    expect(
      screen.getByText(/<b>bad<\/b>/).textContent.length,
    ).toBeLessThanOrEqual(301)
  })
})
